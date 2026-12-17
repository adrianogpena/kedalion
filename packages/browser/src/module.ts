import { AppError } from "@kedalion/contract";
import { BROWSER_DEVTOOLS_ASSET_PREFIX } from "@kedalion/contract/browser-protocol";
import { defineModule, type ModuleContext, type SocketUpgrade, type UnauthHandler } from "@kedalion/core";
import { setInstructions } from "@kedalion/mcp/status";
import { downloads } from "@kedalion/platform/paths";
import { parseProfiles, resolveKey } from "./knowledge/sites";
import { getBrowserService, setBrowserService } from "./holder";
import { browserMigrations, browserSettings, readBrowserConfig, type BrowserStores } from "./ext/g1";
import { createKnowledgeHint, clearStepMarks, type KnowledgeHint, type StepLog } from "./ext/g10";
import { dropNetworkMarks } from "./ext/g13";
import { createBrowserSockets, type BrowserSocketHandler, type BrowserSockets, type BrowserTicketPort } from "./ext/g15";
import { browserRoutes } from "./ext/g16";
import { browserInstructions, integrationsSettings } from "./ext/g14";
import { installPageLib } from "./ext/g6";
import { setTargetStore } from "./ext/g9";
import { createBrowserService } from "./ext/g5";

const TOKEN_CHARS = "abcdefghjkmnpqrstuvwxyz23456789";

/** Tab id shown to the user and passed to the browser tools: `tab_` and 8 random characters, e.g. `tab_k3x9a2qf`. */
function tabToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `tab_${Array.from(bytes, (b) => TOKEN_CHARS[b % TOKEN_CHARS.length]).join("")}`;
}
import {
  bindBrowserRuntime,
  browserDebugState,
  browserRuntimeOptions,
  browserServiceHooks,
  browserToolSet,
  createRuntimeParts,
} from "./ext/g17";
import type { BrowserService, PageToolDeps } from "./types";

interface Live {
  mctx: ModuleContext;
  stores: BrowserStores;
  stepLog: StepLog;
  hint: KnowledgeHint;
  service: BrowserService;
  sockets: BrowserSockets;
  offs: Array<() => void>;
}

let live: Live | undefined;

const need = (): Live => {
  if (!live) throw new AppError("internal", "browser_unavailable", "The browser is not running");
  return live;
};

const tickets: BrowserTicketPort = {
  issue() {
    const t = browserRuntimeOptions().tickets;
    if (!t) throw new AppError("internal", "notReady", "The browser socket is not ready.");
    return t.issue();
  },
};

const deps: PageToolDeps = {
  titleOf: (id) => browserRuntimeOptions().titleOf?.(id),
  isLaunchLive: (id) => browserRuntimeOptions().isLaunchLive?.(id) ?? false,
  knowledgeHint: (caller, origin) => live?.hint.hint(caller, origin) ?? "",
  now: () => Date.now(),
};

type ConfirmAsk = NonNullable<Parameters<typeof browserRoutes>[0]["confirm"]>;

const routes = browserRoutes({
  service: () => getBrowserService(),
  stores: () => need().stores,
  sockets: () => need().sockets,
  confirm: ((...a: Parameters<ConfirmAsk>) => need().mctx.confirm.ask(...a)) as ConfirmAsk,
  knowledgeSites: () => (live ? readBrowserConfig(live.mctx.config.get()).knowledgeSites : []),
  profiles: () => (live ? parseProfiles(readBrowserConfig(live.mctx.config.get()).profiles) : []),
});

/** Sockets for the app's server mux; undefined before `start`. */
export function browserSockets():
  | { upgrades(): Record<string, SocketUpgrade>; http: UnauthHandler; handler: BrowserSocketHandler; devtoolsPrefix: string }
  | undefined {
  const s = live?.sockets;
  if (!s) return undefined;
  return { upgrades: () => s.upgrades(), http: s.http, handler: s.handler, devtoolsPrefix: BROWSER_DEVTOOLS_ASSET_PREFIX };
}

/** The `browser` module: Chromium service, tabs, step log, site knowledge, UI routes and sockets, and the `kedalion-browser` MCP tools. */
export const browserModule = defineModule({
  id: "browser",
  routes,
  settings: { ...browserSettings(), ...integrationsSettings() },
  migrations: browserMigrations(),
  tools: browserToolSet(deps),
  start(mctx: ModuleContext) {
    const settings = () => readBrowserConfig(mctx.config.get());
    const { stores, stepLog } = createRuntimeParts(mctx.db, () => parseProfiles(settings().profiles));
    bindBrowserRuntime({ stores, stepLog, config: () => mctx.config.get() });
    setTargetStore(stores.targets, () => settings().knowledgeSites, (url) => resolveKey(parseProfiles(settings().profiles), url));

    const service = createBrowserService({
      db: mctx.db,
      home: mctx.home,
      downloadsDir: () => downloads(),
      settings,
      isApproved: (key) => mctx.ctx.approvals.isApproved(key),
      notify: (view, toast) => void mctx.ctx.notifications.notify(view, toast),
      log: mctx.log,
      titleOf: deps.titleOf,
      isLaunchLive: deps.isLaunchLive,
      now: deps.now,
      newTabId: tabToken,
    }, browserServiceHooks());
    const hint = createKnowledgeHint(stores, settings);
    const offs: Array<() => void> = [];

    offs.push(
      service.onTabAttach(async (id, session) => {
        await installPageLib(session).catch((e) => mctx.log.warn(`page library not installed on ${id}: ${String(e)}`));
        await browserDebugState.attach(id, session);
      }),
    );
    let known = new Set<string>();
    offs.push(
      service.onEvent((e) => {
        if (e.type !== "tabs") return;
        const now = new Set(e.tabs.map((t) => t.id));
        for (const id of known) if (!now.has(id)) browserDebugState.drop(id);
        known = now;
      }),
    );
    service.setPausedProbe((id) => browserDebugState.paused(id));
    offs.push(browserDebugState.onPausedChange((id, paused, reason) => service.notifyPaused(id, paused, reason)));
    setInstructions("kedalion-browser", browserInstructions);

    const sockets = createBrowserSockets(() => service, tickets, { httpBase: () => service.httpBase() });
    live = { mctx, stores, stepLog, hint, service, sockets, offs };
    setBrowserService(service);

    try {
      const off = mctx.topics.on?.("launch.ended", (data) => {
        const id = (data as { launchId?: unknown } | undefined)?.launchId;
        if (typeof id !== "string") return;
        service.launchEnded(id);
        stepLog.clear(id);
        clearStepMarks(id);
        hint.forget(id);
        dropNetworkMarks(id);
      });
      if (off) offs.push(off);
    } catch (e) {
      mctx.log.warn(`launch.ended not subscribed: ${String(e)}`);
    }
  },
  async onQuit() {
    const l = live;
    if (!l) return;
    for (const off of l.offs) off();
    l.sockets.close();
    try {
      await l.service.stop({ clean: true });
    } finally {
      l.stepLog.prune();
      setBrowserService(undefined);
      bindBrowserRuntime(undefined);
      live = undefined;
    }
  },
  async restore() {
    const l = live;
    if (!l) return;
    await l.service.restoreTabs();
    try {
      const open = new Set(l.mctx.db.all<{ id: string }>("select id from launch where ended_at is null").map((r) => r.id));
      l.stepLog.prune((caller) => caller === "anonymous" || open.has(caller));
    } catch (e) {
      l.mctx.log.warn(`step rows not pruned: ${String(e)}`);
    }
  },
});
