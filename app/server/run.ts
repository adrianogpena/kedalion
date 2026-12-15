// g9: argv, boot wiring, the smoke assertion. `app/server/main.ts` (g9) is the entry that calls `run`.
// Spec: app.md L321-331 (commands and launch); lifecycle.md L14-36 (startup order and errors).
import { STEP_NAMES, boot, INSTANCE_HEADER, installCrashLogging, type BootResult, type HookContext, type StepName } from "@kedalion/core";
import type { ShellHost } from "@kedalion/platform/shell-host";
import { backupsDir } from "@kedalion/store";
import { runPendingImport } from "@kedalion/store/import/index";
import { compose, composeHooks } from "./compose";
import { createImportHelpers } from "./import-helpers";
import { createQuit } from "./quit";
import { createRestore, createTicks } from "./restore";
import { createAppServer } from "./server";
import type { App, AppFlags, AppOptions, Ticks } from "./types";
import { createWindows } from "./windows";

export interface RunResult {
  boot: BootResult;
  /** Set when the process must end now (hand-off, failure, smoke). */
  exitCode?: number;
}

/** Slots other parts fill: `importer` is g17's boot hook (`createImportHelpers` and the engine). */
export interface RunHooks {
  importer?(app: App, ctx: HookContext): void | Promise<void>;
}

export const runHooks: RunHooks = {};

export interface RunExtras {
  /** Called as soon as the app is composed (signals need `app.host.quit`). */
  onApp?(app: App): void;
  /** Installs the uncaught exception and rejection logging (the process entry sets it). */
  crashLogging?: boolean;
}

export const HELP = [
  "Usage: bun start [options]",
  "",
  "  --foreground         keep logs on the console",
  "  --no-open            print the launch URL only (headless dev)",
  "  --dev                development mode",
  "  --port <n>           listen port, 1024-65535",
  "  --smoke              boot without a window, check the start-up steps and quit",
  "  --register           allow shortcuts and registration for a non-default home",
  "  --usage-from <home>  dev only: copy the statusline spool of another home (read-only)",
  "  --restore-wait <pid> set by a restore: wait for that process to end",
  "  --open-url <uri>     open a kedalion:// link in the running app",
  "  -h, --help           show this text",
].join("\n");

const PORT_MESSAGE = "--port wants a port number from 1024 to 65535.";

export function parseArgs(argv: string[]): { flags: AppFlags; help?: boolean; error?: string } {
  const flags: AppFlags = {};
  const open = argv.findIndex((a) => a === "--open-url" || a.startsWith("--open-url="));
  if (open >= 0) {
    const arg = argv[open]!;
    const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[open + 1];
    if (value === undefined || value === "") return { flags, error: "--open-url wants a link." };
    return { flags: { openUrl: value } };
  }
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;
    const value = (): string | undefined => (inline !== undefined ? inline : argv[++i]);
    switch (name) {
      case "--foreground":
        flags.foreground = true;
        break;
      case "--no-open":
        flags.noOpen = true;
        break;
      case "--dev":
        flags.dev = true;
        break;
      case "--smoke":
        flags.smoke = true;
        break;
      case "--register":
        flags.register = true;
        break;
      case "--help":
      case "-h":
        help = true;
        break;
      case "--port": {
        const v = value();
        const n = v !== undefined && /^\d+$/.test(v) ? Number(v) : NaN;
        if (!(n >= 1024 && n <= 65535)) return { flags, error: PORT_MESSAGE };
        flags.port = n;
        break;
      }
      case "--restore-wait": {
        const v = value();
        const n = v !== undefined && /^\d+$/.test(v) ? Number(v) : NaN;
        if (!(n > 0)) return { flags, error: "--restore-wait wants a process id." };
        flags.restoreWait = n;
        break;
      }
      case "--usage-from": {
        const v = value();
        if (v === undefined || v === "") return { flags, error: "--usage-from wants a data folder." };
        flags.usageFrom = v;
        break;
      }
      default:
        return { flags, error: `Unknown option ${arg}. Run with --help.` };
    }
  }
  if (flags.usageFrom !== undefined && !flags.dev) return { flags, error: "--usage-from works only with --dev." };
  return help ? { flags, help: true } : { flags };
}

/** The steps a smoke start must have run: every step up to `window`; `crashDialog` and `restore` depend on the decision. */
export function expectedSteps(): StepName[] {
  return STEP_NAMES.slice(0, STEP_NAMES.indexOf("window") + 1);
}

export function diffSteps(actual: readonly StepName[], expected: readonly StepName[] = expectedSteps()): string | undefined {
  const upTo: StepName[] = actual.filter((s) => s !== "crashDialog" && s !== "restore");
  if (upTo.length === expected.length && upTo.every((s, i) => s === expected[i])) return undefined;
  const missing = expected.filter((s) => !upTo.includes(s));
  const extra = upTo.filter((s) => !expected.includes(s));
  return [
    `Start-up steps differ.`,
    `  expected: ${expected.join(", ")}`,
    `  actual:   ${upTo.join(", ")}`,
    ...(missing.length > 0 ? [`  missing:  ${missing.join(", ")}`] : []),
    ...(extra.length > 0 ? [`  extra:    ${extra.join(", ")}`] : []),
  ].join("\n");
}

async function smokeChecks(app: App, base: string): Promise<string | undefined> {
  try {
    const hand = await fetch(`${base}/api/instance/open`, { method: "POST", body: "{}", headers: { [INSTANCE_HEADER]: app.instance.secret } });
    if (hand.status !== 200) return `/api/instance/open answered ${hand.status}.`;
    const rpc = await fetch(`${base}/api/info`, { method: "POST", body: "{}", headers: { "x-kedalion-token": app.auth.token } });
    if (rpc.status !== 200) return `/api/info answered ${rpc.status}.`;
  } catch (e) {
    return `request failed: ${e instanceof Error ? e.message : String(e)}`;
  }
  return undefined;
}

export async function run(opts: AppOptions, shell: ShellHost, extras: RunExtras = {}): Promise<RunResult> {
  const flags = opts.flags;
  const print = opts.print ?? ((m: string) => console.log(m));
  const smoke = flags.smoke === true;
  const headless = smoke || flags.noOpen === true;

  const app = compose(opts);
  extras.onApp?.(app);
  if (extras.crashLogging) installCrashLogging(app.log);

  const server = createAppServer(app);
  const windows = createWindows({ app, server, shell });
  const quit = createQuit({ app, windows, shell: smoke ? { onEndOfSession() {} } : shell });
  const restore = createRestore(app);
  const ticks: Ticks = createTicks(app);

  const hooks = {
    ...composeHooks(app, shell),
    async importer(ctx: HookContext) {
      restore.baseline(ctx);
      try {
        const log = app.log("import");
        await runPendingImport({
          db: ctx.db,
          home: app.home,
          vault: { get: async (ref) => app.platform.vault.get(ref), set: async (ref, value) => app.platform.vault.set(ref, value) },
          helpers: createImportHelpers(app),
          log: (m) => log.error(m),
        });
      } catch (e) {
        app.log("import").error(`import failed: ${e instanceof Error ? e.message : "unknown error"}`);
      }
      await runHooks.importer?.(app, ctx);
    },
    collectors: (ctx: HookContext) => restore.baseline(ctx),
    restore: (ctx: HookContext) => restore.restore(ctx),
  };

  const result = await boot({
    home: app.home,
    backupsDir: backupsDir(app.home),
    flags,
    platform: app.platform,
    store: app.store,
    migrations: app.registry.migrations,
    lock: app.instance,
    listen: () => server.listen(),
    openWindow() {
      if (smoke) return;
      if (headless) {
        print(server.launchUrl());
        return;
      }
      windows.openMain();
      windows.restoreOpenSet();
      if (flags.dev === true) {
        const reusable = app.auth.reusableCode();
        print(reusable === undefined ? server.launchUrl() : `${app.origin()}/?c=${reusable}`);
      }
    },
    askCrashLoop: (ctx) => restore.askCrashLoop(ctx),
    modules: app.registry.modules,
    moduleContext: (ctx, m) => app.moduleContext(ctx, m),
    hooks,
    notify: (toast) => app.notifier.notify("app", { ...toast, force: true }),
    print,
    log: (m) => app.log("boot").error(m),
    state: app.state,
  });

  if (result.status === "handed-off") {
    app.exit(result.exitCode);
    return { boot: result, exitCode: result.exitCode };
  }
  if (result.status === "failed") {
    app.exit(1);
    return { boot: result, exitCode: 1 };
  }

  if (smoke) {
    const problem = diffSteps(result.steps) ?? (await smokeChecks(app, `http://127.0.0.1:${result.listener.port}`));
    if (problem !== undefined) {
      print(problem);
      try {
        await app.quitModules();
      } catch {}
      result.listener.close();
      app.exit(1);
      return { boot: result, exitCode: 1 };
    }
    print(`Smoke ok: ${result.steps.join(", ")}`);
    await quit.quit("signal");
    return { boot: result, exitCode: 0 };
  }

  ticks.start();
  if (!headless && result.decision === "clean") void restore.askVault();
  return { boot: result };
}
