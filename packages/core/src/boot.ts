import { decide, readFlags, writeStart, type Decision } from "./crash";
import type { ModuleContext, ModuleDef } from "./registry";
import { DbNewer, DbUnreadable, type Db, type Migration, type PlatformPort, type StorePort, type ToastInput } from "./ports";

export const STEP_NAMES = [
  "lock",
  "listen",
  "swap",
  "db",
  "migrate",
  "crash",
  "importer",
  "approvals",
  "modules",
  "worker",
  "mcp",
  "statusline",
  "files",
  "collectors",
  "agents",
  "window",
  "crashDialog",
  "restore",
] as const;
export type StepName = (typeof STEP_NAMES)[number];
export type HookName = Exclude<StepName, "lock" | "listen" | "swap" | "db" | "migrate" | "crash" | "modules">;

export const MSG = {
  restoreMove: (message: string) =>
    `The backup could not be restored: ${message}. Close what holds the files and start again.`,
  busyPort: (port: number | string) => `Port ${port} is in use (another Kedalion?)`,
  migration: (message: string, backupsDir: string) =>
    `Kedalion could not update its database: ${message}. Fix the cause and start again; backups are in ${backupsDir}.`,
  unreadable: (message: string, backupsDir: string, home: string) =>
    `kedalion.db cannot be read: ${message}. Copy a folder from ${backupsDir} to ${home}/restore.pending and start again.`,
  newer: () => "kedalion.db is from a newer Kedalion. Update (git pull) or restore a backup the same way.",
  generic: (message: string) => `Kedalion could not start: ${message}. Run bun install, then bun start.`,
} as const;

export const CRASH_LOOP_QUESTION =
  "Kedalion did not close properly twice in a row. Restore the last session or start clean?";

export class BootState {
  ready = false;
}

export interface HookContext {
  db: Db;
  decision: Decision;
  uncleanCount: number;
}

export interface BootFlags {
  foreground?: boolean;
  smoke?: boolean;
  noOpen?: boolean;
  dev?: boolean;
}

export interface Listener {
  port: number | string;
  close(): void;
}

export interface InstanceLock {
  acquire(): Promise<boolean>;
  handOff(): Promise<void>;
  release(): void;
}

export interface BootDeps {
  home: string;
  backupsDir: string;
  flags: BootFlags;
  platform: Pick<PlatformPort, "showError">;
  store: StorePort;
  migrations: Migration[];
  lock: InstanceLock;
  listen(): Promise<Listener>;
  openWindow(ctx: HookContext): void | Promise<void>;
  askCrashLoop?(ctx: HookContext): void | Promise<void>;
  /** Modules to start (registry order). With it, step `modules` runs after the `importer` and `approvals` hooks and before `worker`. */
  modules?: ModuleDef[];
  /** Builds the `ModuleContext` of one module (shared context, vault, config, topic bus, registry; `log` = `log(module.id)`). */
  moduleContext?(ctx: HookContext, module: ModuleDef): ModuleContext | Promise<ModuleContext>;
  hooks?: Partial<Record<HookName, (ctx: HookContext) => void | Promise<void>>>;
  /** Raises the one boot toast (the store's swap notice); the app wires it to the notifier. */
  notify?(toast: ToastInput): void;
  print?(message: string): void;
  log?(message: string): void;
  state?: BootState;
}

export type BootResult =
  | { status: "started"; steps: StepName[]; decision: Decision; uncleanCount: number; db: Db; listener: Listener }
  | { status: "handed-off"; steps: StepName[]; exitCode: number }
  | { status: "failed"; steps: StepName[]; exitCode: 1; message: string };

class StartupError extends Error {
  constructor(public override message: string) {
    super(message);
  }
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function boot(deps: BootDeps): Promise<BootResult> {
  const steps: StepName[] = [];
  const state = deps.state ?? new BootState();
  state.ready = false;
  let listener: Listener | undefined;
  let db: Db | undefined;
  let lockHeld = false;

  const step = async <T>(name: StepName, fn: () => T | Promise<T>): Promise<T> => {
    steps.push(name);
    return await fn();
  };

  try {
    const held = await step("lock", () => deps.lock.acquire());
    if (!held) {
      if (deps.flags.smoke) return { status: "handed-off", steps, exitCode: 1 };
      await deps.lock.handOff();
      return { status: "handed-off", steps, exitCode: 0 };
    }
    lockHeld = true;

    listener = await step("listen", async () => {
      try {
        return await deps.listen();
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === "EADDRINUSE") {
          const port = (e as { port?: number | string }).port ?? "";
          throw new StartupError(MSG.busyPort(port));
        }
        throw e;
      }
    });

    const swapNotice = await step("swap", () => {
      let result;
      try {
        result = deps.store.swapRestorePending(deps.home);
      } catch (e) {
        throw new StartupError(MSG.restoreMove(errText(e)));
      }
      if (result.error) throw new StartupError(MSG.restoreMove(result.error));
      return result.notice;
    });
    if (swapNotice) {
      try {
        deps.notify?.({ body: swapNotice });
      } catch (e) {
        deps.log?.(`swap notice not shown: ${errText(e)}`);
      }
    }

    const opened = await step("db", () => {
      try {
        const d = deps.store.open(`${deps.home}/kedalion.db`);
        db = d;
        return { db: d, flags: readFlags(d) };
      } catch (e) {
        if (e instanceof DbNewer) throw new StartupError(MSG.newer());
        if (e instanceof DbUnreadable) {
          throw new StartupError(MSG.unreadable(errText(e), deps.backupsDir, deps.home));
        }
        throw e;
      }
    });
    const openDb = opened.db;

    await step("migrate", () => {
      try {
        deps.store.migrate(openDb, deps.migrations, {
          beforePending: (oldVersion) => deps.store.backupBeforeMigration(openDb, oldVersion),
        });
      } catch (e) {
        if (e instanceof DbNewer) throw new StartupError(MSG.newer());
        throw new StartupError(MSG.migration(errText(e), deps.backupsDir));
      }
    });

    const flags = opened.flags;
    const { decision, uncleanCount } = await step("crash", () => {
      const d = decide(flags);
      writeStart(openDb, d.uncleanCount);
      return d;
    });

    const ctx: HookContext = { db: openDb, decision, uncleanCount };
    const runHooks = async (names: HookName[]) => {
      for (const name of names) await step(name, () => deps.hooks?.[name]?.(ctx));
    };
    await runHooks(["importer", "approvals"]);
    if (deps.modules && deps.modules.length > 0) {
      await step("modules", async () => {
        if (!deps.moduleContext) throw new Error("boot: modules given without moduleContext");
        for (const m of deps.modules ?? []) {
          if (m.start) await m.start(await deps.moduleContext(ctx, m));
        }
      });
    }
    await runHooks(["worker", "mcp", "statusline", "files", "collectors", "agents"]);

    await step("window", () => deps.openWindow(ctx));
    state.ready = true;

    if (decision === "ask") {
      await step("crashDialog", async () => {
        await deps.askCrashLoop?.(ctx);
        await deps.hooks?.crashDialog?.(ctx);
      });
    }
    if (decision === "restore") {
      await step("restore", () => deps.hooks?.restore?.(ctx));
    }

    return { status: "started", steps, decision, uncleanCount, db: openDb, listener };
  } catch (e) {
    state.ready = false;
    const message = e instanceof StartupError ? e.message : MSG.generic(errText(e));
    try {
      listener?.close();
    } catch {}
    try {
      (db as Db | undefined)?.close();
    } catch {}
    if (lockHeld) {
      try {
        deps.lock.release();
      } catch {}
    }
    deps.log?.(message);
    const { foreground, smoke, noOpen, dev } = deps.flags;
    if (foreground || smoke || noOpen || dev) (deps.print ?? console.error)(message);
    else await deps.platform.showError("Kedalion", message);
    return { status: "failed", steps, exitCode: 1, message };
  }
}
