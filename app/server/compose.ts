/// <reference path="../../packages/sql/src/oracledb.d.ts" />
// g4: builds every long-lived object of the process from options; opens nothing but the log and config.json.
// Spec: lifecycle.md L14-32 (startup order), app.md L14-24 (settings file), L65-85 (approvals), L229-244 (record stores, core tables),
// L268-278 (toasts and notifications); process.md (module tiers); redesign.md L81-88 (transport, threat model, logging).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { AppError, buildConfigSchema } from "@kedalion/contract";
import {
  APPROVALS_FILE,
  BootState,
  approvalKey,
  changedKeys,
  createApprovals,
  createAuth,
  createConfigStore,
  createConfirm,
  createContext,
  createDialog,
  createInstance,
  createLog,
  createNotifier,
  createProjectsStore,
  createRegistry,
  createUiState,
  toastInitial,
  type ConfigStore,
  type ContextHandle,
  type HookContext,
  type Level,
  type ModuleContext,
  type ModuleDef,
  type Notifier,
} from "@kedalion/core";
import type { Db, PlatformPort, StorePort } from "@kedalion/core/ports";
import { agentsRuntimeOptions } from "@kedalion/agents/ext/g16";
import { agentsModule } from "@kedalion/agents/module";
import { agentsInitial } from "@kedalion/agents/runtime/snapshot-host";
import { setBrowserRuntimeOptions } from "@kedalion/browser/ext/g17";
import { browserModule } from "@kedalion/browser/module";
import { collectorInitial, collectorStateInitial, collectorWatch } from "@kedalion/collectors/routes";
import { collectorsModule } from "@kedalion/collectors/module";
import { coreHost, coreModule } from "@kedalion/core/module";
import { setIndexerState } from "@kedalion/dashboard/ext/g18";
import { dashboardModule } from "@kedalion/dashboard/module";
import { dataModule } from "@kedalion/data/module";
import { setFlushAsker } from "@kedalion/explorer/journal";
import { explorerModule } from "@kedalion/explorer/module";
import { filesModule } from "@kedalion/files/module";
import { createPageWatch } from "@kedalion/files/page-watch";
import { gitModule } from "@kedalion/git/module";
import { httpModule } from "@kedalion/http/module";
import { kubeModule } from "@kedalion/kube/module";
import { mcpConfigFile, mcpModule, mcpToken } from "@kedalion/mcp/module";
import { openExternal as openExternalIn } from "@kedalion/platform/browser-launch";
import { launchDetached, openArgv, openWithDefault, revealInFolder } from "@kedalion/platform/open";
import { createNotifier as createPlatformNotifier, type Notifier as PlatformNotifier } from "@kedalion/platform/notifier";
import type { ShellHost } from "@kedalion/platform/shell-host";
import { sqlModule } from "@kedalion/sql/module";
import { createConfigWriter, createStore, type VaultEntry } from "@kedalion/store";
import { cancelRestore } from "@kedalion/store/backup";
import { storeHost, storeModule } from "@kedalion/store/module";
import { spawnSurvivor } from "@kedalion/platform/job-object";
import { relaunchArgv } from "./restart";
import { setCoreTicketIssuer, terminalHolder, terminalModule } from "@kedalion/terminal";
import { appTopics, createAppBus } from "./bus";
import { createPlatformPort } from "./platform-port";
import type { App, AppHost, AppOptions } from "./types";

const RESTORE_CANCELLED = "Restore cancelled.";

/**
 * Every module in start order: core and store first, files before git, data before sql. `terminal` starts right
 * before `agents` (`agents.start` reads `terminalHolder`); it scans `registry.modules`, not the start order, for
 * launchers, and so does `collectors` for sources, so both orders hold. `collectors` starts before `dashboard`
 * (dashboard.start reads `collectorsHost` and `ctx.subscribe`, both filled by collectors.start).
 */
export function appModules(): ModuleDef[] {
  return [
    coreModule,
    storeModule,
    filesModule,
    gitModule,
    dataModule,
    sqlModule,
    httpModule,
    kubeModule,
    mcpModule,
    explorerModule,
    terminalModule,
    agentsModule,
    browserModule,
    collectorsModule,
    dashboardModule,
  ];
}

/** Module ids in shutdown order (lifecycle.md L40-54); modules not listed follow in reverse start order. */
const SHUTDOWN_ORDER = [
  "explorer",
  "agents",
  "terminal",
  "browser",
  "collectors",
  "kube",
  "files",
  "git",
  "sql",
  "data",
  "dashboard",
  "mcp",
  "store",
  "core",
];

const asRecord = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});

function readVersion(root: string): string {
  try {
    const v = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" ? v : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function readCommit(root: string): string {
  try {
    const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true });
    return r.status === 0 ? r.stdout.trim() : "";
  } catch {
    return "";
  }
}

export function compose(opts: AppOptions): App {
  const { home, flags } = opts;
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const platform: PlatformPort = opts.platform ?? createPlatformPort(home);
  const registry = createRegistry(opts.modules ?? appModules());
  const store: StorePort =
    opts.store ?? createStore({ home, knownVersion: registry.migrations.length, now: () => new Date(now()) });
  const log = createLog({ dir: home, level: "info", foreground: flags.foreground === true });
  const state = new BootState();
  const host: AppHost = {};

  let port = 0;
  let db: Db | undefined;
  let handle: ContextHandle | undefined;
  let platformNotifier: PlatformNotifier | undefined;
  let commit: string | undefined;
  const origin = () => `http://127.0.0.1:${port}`;

  const confirm = createConfirm({
    deliver: (page, message) => host.deliver?.(page, message),
    reveal: () => host.windows?.focusMain(),
  });

  const approvals = createApprovals({
    file: join(home, APPROVALS_FILE),
    json: platform.json,
    confirm: (q, o) => confirm.ask(q, o.page === undefined ? {} : { page: o.page }),
  });

  const changeListeners = new Set<(keys: string[]) => void>();
  const applyLogLevel = (config: Record<string, unknown>) => {
    const level = asRecord(config.general).logLevel;
    if (level === "error" || level === "warn" || level === "info" || level === "debug") log.setLevel(level as Level);
  };

  const pageWatch = createPageWatch({
    publish: (batch) => bus.publish("files.changes", batch),
    warn: (message) => log("files").warn(message),
  });

  const bus = createAppBus({
    topics: appTopics(registry.topics),
    initial: {
      toast: toastInitial(() => notifier.log()),
      config: () => Object.keys(config.get()),
      windows: () => host.windows?.list() ?? [],
      projects: () => handle?.ctx.stores.projects.list(),
      collector: collectorInitial,
      collectorState: collectorStateInitial,
      "agents.sessions": () => agentsInitial("sessions"),
      "agents.status": () => agentsInitial("status"),
      "agents.usage": () => agentsInitial("usage"),
      "agents.git": () => agentsInitial("git"),
      "agents.accountPrefs": () => agentsInitial("accountPrefs"),
    },
    watch: (name, count) => {
      collectorWatch(name, count);
      pageWatch.watch(name, count);
    },
    log: log("bus"),
  });

  const configStore: ConfigStore = createConfigStore({
    file: join(home, "config.json"),
    schema: buildConfigSchema(registry.settings),
    writer: createConfigWriter({ restrict: (file) => platform.fileperms.restrict(file) }),
    check: (patch, current, ctx) => approvals.check(patch, current, ctx),
    onChange(next, prev) {
      applyLogLevel(next);
      const keys = changedKeys(prev, next);
      for (const cb of [...changeListeners]) {
        try {
          cb(keys);
        } catch (e) {
          log("config").error(`config listener failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    },
    publish: bus.publish,
  });
  const config: ConfigStore & { onChange(cb: (keys: string[]) => void): () => void } = Object.assign(configStore, {
    onChange(cb: (keys: string[]) => void) {
      changeListeners.add(cb);
      return () => void changeListeners.delete(cb);
    },
  });
  const loaded = config.load();
  if (loaded.error) log("config").warn(loaded.error);
  applyLogLevel(config.get());

  const auth = createAuth({ dev: flags.dev === true, now });
  const tickets = { issue: () => auth.issueTicket() };

  const desktop = {
    openExternal(url: string): void | Promise<void> {
      if (opts.desktop) return opts.desktop.openExternal(url);
      const spec = asRecord(config.get().general).browser;
      openExternalIn(url, typeof spec === "string" ? spec : undefined, {
        approved: (exe) => approvals.isApproved(approvalKey.externalBrowser(exe)),
      });
    },
    notify(view: string, toast: { title?: string; body: string; url?: string; launch?: string; path?: string; scope?: string; force?: boolean }) {
      if (opts.desktop) {
        const link = toast.launch ?? toast.url;
        opts.desktop.toast({ title: toast.title ?? "Kedalion", body: toast.body, ...(link === undefined ? {} : { link }) });
        return;
      }
      platformNotifier ??= createPlatformNotifier({ doNotDisturb: () => false });
      platformNotifier.notify(view, toast);
    },
  };

  const notifier: Notifier = createNotifier({
    desktop,
    doNotDisturb: () => asRecord(config.get().agents).doNotDisturb === true,
    publish: bus.publish,
    now,
  });

  const instance = createInstance({
    home,
    platform: { json: platform.json, processAlive: platform.processAlive, fileperms: platform.fileperms },
    flags: {
      ...(flags.dev === undefined ? {} : { dev: flags.dev }),
      ...(flags.smoke === undefined ? {} : { smoke: flags.smoke }),
      ...(flags.restoreWait === undefined ? {} : { restoreWait: flags.restoreWait }),
    },
    ...(flags.openUrl === undefined ? {} : { uri: flags.openUrl }),
    ...(opts.print === undefined ? {} : { print: opts.print }),
    now,
  });

  function ensureHandle(hookDb: Db): ContextHandle {
    if (handle) return handle;
    db = hookDb;
    const dialog = createDialog({ db: hookDb, home: homedir(), now });
    handle = createContext({
      origin,
      desktop,
      notifications: notifier,
      stores: {
        projects: createProjectsStore({ db: hookDb, takePickedFolder: (p) => dialog.takeOpened(p) }),
        uiState: createUiState(hookDb),
        dialog,
      },
      log,
      approvals,
    });
    return handle;
  }

  const app: App = {
    opts,
    home,
    flags,
    state,
    log,
    config,
    confirm,
    approvals,
    auth,
    bus,
    notifier,
    registry,
    platform,
    store,
    instance,
    host,
    port: () => port,
    setPort(p) {
      port = p;
    },
    origin,
    db() {
      if (!db) throw new AppError("internal", "notReady", "The database is not open yet.");
      return db;
    },
    moduleContext(hctx: HookContext, module: ModuleDef): ModuleContext {
      const h = ensureHandle(hctx.db);
      return {
        ctx: h.ctx,
        db: hctx.db,
        home,
        config,
        topics: { publish: bus.publish, subscriberCount: bus.subscriberCount, on: bus.on },
        tickets,
        vault: platform.vault,
        log: log(module.id),
        confirm,
        registry,
        fill: h.fill,
      };
    },
    async quitModules() {
      const rank = (id: string) => {
        const i = SHUTDOWN_ORDER.indexOf(id);
        return i < 0 ? SHUTDOWN_ORDER.length : i;
      };
      const order = registry.modules
        .map((m, i) => ({ m, i }))
        .sort((a, b) => rank(a.m.id) - rank(b.m.id) || b.i - a.i)
        .map((x) => x.m);
      for (const m of order) {
        if (!m.onQuit) continue;
        const t0 = Date.now();
        try {
          await m.onQuit();
          const ms = Date.now() - t0;
          if (ms >= 200) log(m.id).info(`onQuit took ${ms} ms`);
        } catch (e) {
          log(m.id).error(`onQuit failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    },
    exit(code) {
      try {
        db?.close();
      } catch {}
      db = undefined;
      try {
        instance.release();
      } catch {}
      void platformNotifier?.close().catch(() => {});
      (opts.exit ?? ((c: number) => process.exit(c)))(code);
    },
  };

  coreHost.set({
    tickets,
    info: () => ({
      name: "Kedalion",
      version: readVersion(opts.root),
      commit: (commit ??= readCommit(opts.root)),
      platform: process.platform,
      arch: process.arch,
      hostname: hostname(),
      bun: process.versions.bun ?? "",
      dataDir: home,
      startedAt,
      port,
      dev: flags.dev === true,
    }),
    openFolder(what) {
      const { argv, verbatim } = openArgv(what === "logs" ? join(home, "logs") : home);
      launchDetached(argv, verbatim);
    },
    openConfigFile() {
      const file = join(home, "config.json");
      try {
        openWithDefault(file);
      } catch {
        revealInFolder(file);
      }
    },
    exit() {
      if (host.quit) void host.quit("user");
      else app.exit(0);
    },
    async quit() {
      if (host.quit) return host.quit("user");
      app.exit(0);
      return true;
    },
    windows: {
      popOut(view, title) {
        if (!host.windows) throw new AppError("internal", "notReady", "Windows are not ready.");
        return host.windows.popOut(view, title);
      },
      popIn(view) {
        if (!host.windows) throw new AppError("internal", "notReady", "Windows are not ready.");
        return host.windows.popIn(view);
      },
      list: () => host.windows?.list() ?? [],
    },
  });

  const vaultEntries = async (): Promise<VaultEntry[]> => {
    const file = platform.json.read<{ items: Record<string, unknown> }>(
      join(home, "vault.dat"),
      (v): v is { items: Record<string, unknown> } => asRecord(v).items !== undefined && typeof asRecord(v).items === "object",
    );
    const out: VaultEntry[] = [];
    for (const ref of Object.keys(file?.items ?? {})) {
      let value: string | undefined;
      try {
        value = await platform.vault.get(ref);
      } catch {
        value = undefined;
      }
      out.push({ ref, value });
    }
    return out;
  };
  storeHost.set({
    openFolder(path) {
      const { argv, verbatim } = openArgv(path);
      launchDetached(argv, verbatim);
    },
    vaultEntries,
    onRestoreStaged() {
      host.relaunch = () => spawnSurvivor(relaunchArgv(process.execPath, process.argv, process.pid));
      void host.quit?.("user").then((quitting) => {
        if (quitting) return;
        host.relaunch = undefined;
        cancelRestore(home);
        void host.askPages?.("ui.notice", { text: RESTORE_CANCELLED }, 2000);
      });
    },
    now: () => new Date(now()),
  });

  setCoreTicketIssuer(tickets);

  const launchTitle = (launchId: string): string | undefined => {
    try {
      const row = app
        .db()
        .get<{ title: string | null }>(
          "select coalesce(s.custom_title, s.ai_title, s.title) as title from launch l join session s on s.id = l.claude_session_id where l.id = ? limit 1",
          [launchId],
        );
      return row?.title ?? undefined;
    } catch {
      return undefined;
    }
  };
  setBrowserRuntimeOptions({
    tickets,
    isLaunchLive(launchId) {
      try {
        return app.db().get("select 1 as x from launch where id = ? and ended_at is null", [launchId]) !== undefined;
      } catch {
        return false;
      }
    },
    titleOf: launchTitle,
  });

  Object.assign(agentsRuntimeOptions, {
    screenLines: (id: string) => (terminalHolder.ready ? terminalHolder.get().sessions.screenLines?.(id) : undefined),
    subscriberCount: (topic: string) => bus.subscriberCount(topic),
    mcpConfig: () => mcpConfigFile(home),
    mcpToken: () => mcpToken(),
    ...(flags.register === undefined ? {} : { register: flags.register }),
  });

  bus.on("projects", () => void pageWatch.sync());

  setFlushAsker(async (ms) => {
    await host.askPages?.("ui.flush", {}, ms);
  });

  let indexer: "ok" | "indexing" | "down" = "ok";
  bus.on("status", (data) => {
    const s = asRecord(data);
    indexer = asRecord(s.errors).agents !== undefined ? "down" : asRecord(s.busy).agents === true ? "indexing" : "ok";
  });
  setIndexerState(() => indexer);

  return app;
}

/** Boot hooks that need no window: approvals load, worker, mcp, statusline, files, agents (see conventions.md). */
export function composeHooks(app: App, _shell?: ShellHost): Record<string, () => void | Promise<void>> {
  return {
    approvals() {
      const r = app.config.reload();
      if (r.error) app.log("config").warn(r.error);
      app.approvals.load();
    },
    worker() {},
    mcp() {},
    statusline() {},
    files() {},
    agents() {},
  };
}
