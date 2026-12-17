// BrowserService: lazy start, tabs through the registry, events, clipboard, downloads, waiting toast, restore, death.
// Spec: browser.md L64-66, L277-298; lifecycle.md L41-53, L76, L87-88, L102.
import { mkdirSync, rmSync } from "node:fs";
import { link, readdir, rm, stat, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  answerDialog,
  applyEmulation,
  type CdpClient,
  type CdpSession,
  type ClipboardReader,
  createClipboardReader,
  createConnection,
  createInterceptor,
  createSessionManager,
  createTabs,
  type Emulation,
  type Interceptor,
  isLocalHost,
  type InterceptRule,
  type LaunchedBrowser,
  type LaunchOptions,
  launchBrowser,
  type TabInfo,
  watchCertificateErrors,
  watchDownloads,
  watchPage,
  type BrowserTabs,
} from "@kedalion/cdp";
import { findProcessesByCommandLine, killTree, processAlive, processStartTime } from "@kedalion/platform/process";
import { browserError } from "../ext/g1";
import { createEventStore, type EventStore } from "../events/store";
import { createDeathCounter, resolveExecutable } from "../launch/executable";
import { acquireLock, killStaleBrowsers, type LockDeps, releaseLock } from "../launch/lock";
import { sanitiseFileName, uniquePath } from "../launch/names";
import { createSavedTabs, type SavedTab } from "../launch/saved-tabs";
import { createRegistry } from "../registry/registry";
import { createFavicons } from "./favicon";
import type {
  TabInfoWire,
  BrowserEvent,
  BrowserService,
  BrowserServiceDeps,
  BrowserStatus,
  Caller,
  OpenedBy,
  ResolveKind,
  TabRecord,
  WaitReason,
} from "../types";

/** Test seams: fake launch, CDP client, executable, lock, stale-browser search. Production leaves them unset. */
export interface ServiceHooks {
  launch?: (opts: LaunchOptions) => Promise<LaunchedBrowser>;
  connect?: (b: LaunchedBrowser) => CdpClient;
  executable?: (setting: string) => string;
  lock?: LockDeps;
  findStale?: (substring: string) => { pid: number }[];
  copyDelayMs?: number;
  warnBytes?: number;
}

const WAIT_TOAST_MS = 5 * 60_000;
const COPY_DELAY_MS = 150;
const SW_WARN_BYTES = 1024 ** 3;
const SW_WALK_CAP_MS = 10_000;
const WAITING_BODY = "Claude is waiting for you in the Browser view";
const WAITING_LAUNCH = "kedalion://view?id=browser";
const RESTARTED = "The browser restarted.";

interface PerTab {
  offs: Array<() => void>;
  interceptor: Interceptor;
  session: CdpSession;
}

const USER = "user";
const ANON = "anonymous";

export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

/** Bytes under `dir`; undefined when the walk passed the deadline. Missing dir = 0. */
async function dirBytes(dir: string, deadline: number): Promise<number | undefined> {
  let total = 0;
  const walk = async (d: string): Promise<boolean> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return true;
    }
    for (const e of entries) {
      if (Date.now() > deadline) return false;
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (!(await walk(p))) return false;
      } else {
        try {
          total += (await stat(p)).size;
        } catch {
          // gone
        }
      }
    }
    return true;
  };
  return (await walk(dir)) ? total : undefined;
}

export function createBrowserService(deps: BrowserServiceDeps, hooks: ServiceHooks = {}): BrowserService {
  const profile = join(deps.home, "browser-profile");
  const spillDir = join(deps.home, "spill");
  const registry = createRegistry({
    maxTabs: () => deps.settings().maxTabs,
    now: deps.now,
    isLaunchLive: deps.isLaunchLive,
    titleOf: deps.titleOf,
    ...(deps.newTabId ? { newId: deps.newTabId } : {}),
  });
  const saved = createSavedTabs(deps.db);
  const deaths = createDeathCounter(deps.now);
  const lockDeps: LockDeps = hooks.lock ?? {
    pid: process.pid,
    now: deps.now,
    processAlive,
    processStartTime: (pid) => (processStartTime(pid) ?? null) as unknown as number | null,
  };

  const listeners = new Set<(e: BrowserEvent) => void>();
  const attachListeners = new Set<(id: string, session: CdpSession) => void | Promise<void>>();
  const emit = (e: BrowserEvent): void => {
    for (const l of [...listeners]) l(e);
  };

  let state: BrowserStatus["state"] = "stopped";
  let error: string | undefined;
  let launched: LaunchedBrowser | undefined;
  let client: CdpClient | undefined;
  let tabs: BrowserTabs | undefined;
  let clipboard: ClipboardReader | undefined;
  let clipboardContext: string | undefined;
  let eventStore: EventStore | undefined;
  let starting: Promise<void> | undefined;
  let stopping = false;
  let saveEnabled = false;
  let offs: Array<() => void> = [];
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let pending: { owner: string; openedBy: OpenedBy } | undefined;
  let rules: InterceptRule[] = [];
  let pausedProbe: (tabId: string) => boolean = () => false;
  let viewerShows: string | null = null;
  let nextId = 1;
  let capabilities: BrowserStatus["capabilities"];

  const perTab = new Map<string, PerTab>();
  const provisional = new Set<string>();
  const emulations = new Map<string, Emulation>();
  const pausedReasons = new Map<string, string>();
  const dialogs = new Map<string, { kind: string; message: string; defaultPrompt?: string }>();
  const choosers = new Map<string, { tab: string; backendNodeId: number }>();
  const selects = new Map<string, { tab: string; nodeRef: string }>();
  const waited = new Map<string, number>();

  const ownerKey = (caller: Caller): string => (caller === null || caller === "" ? ANON : caller);
  const requireTabs = (): BrowserTabs => {
    if (!tabs) throw browserError("browser_unavailable", "The browser is not running");
    return tabs;
  };
  const requireRec = (id: string): TabRecord => {
    const rec = registry.get(id);
    if (!rec) throw browserError("unknown_tab", `Unknown tab: ${id}. Use browser_tabs to list the tabs.`);
    return rec;
  };
  const activeId = (): string | undefined => {
    const target = tabs?.active();
    return target ? registry.byTarget(target)?.id : undefined;
  };
  const favicons = createFavicons();
  const tabInfos = (): TabInfoWire[] =>
    registry.list().map((rec) => {
      const label = registry.ownerInfo(rec);
      const favicon = favicons.get(rec.url);
      return { ...rec, ...(label ? { label } : {}), ...(dialogs.has(rec.id) ? { dialog: true } : {}), ...(favicon ? { favicon } : {}) };
    });
  const emitTabs = (): void => emit({ type: "tabs", tabs: tabInfos(), active: activeId() });

  function loadFavicon(rec: TabRecord): void {
    if (rec.loading) return;
    const session = perTab.get(rec.id)?.session;
    if (!session) return;
    void favicons
      .load(rec.url, session)
      .then((changed) => {
        if (changed && tabs) emitTabs();
      })
      .catch(() => undefined);
  }

  function scheduleSave(): void {
    if (!saveEnabled) return;
    const list = registry.list();
    const active = list.findIndex((r) => r.id === activeId());
    const items: SavedTab[] = list.map((r) => ({ url: r.url, owner: r.owner, pinned: r.pinned, openedBy: r.openedBy }));
    saved.schedule({ tabs: items, active: active >= 0 ? active : Math.max(0, items.length - 1) });
  }

  function ensureRecord(targetId: string): TabRecord {
    const known = registry.byTarget(targetId);
    if (known) return known;
    const p = pending;
    pending = undefined;
    const rec = registry.add({
      targetId,
      url: "",
      title: "",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      owner: p?.owner ?? USER,
      openedBy: p?.openedBy ?? "user",
      pinned: null,
    });
    if (!p) provisional.add(rec.id);
    return rec;
  }

  function applyInfo(info: TabInfo): void {
    const rec = registry.byTarget(info.id);
    if (!rec) return;
    if (provisional.delete(rec.id) && info.openerId) {
      const opener = registry.byTarget(info.openerId);
      registry.update(rec.id, { owner: opener?.owner ?? USER, openedBy: "link" });
    }
    registry.update(rec.id, { url: info.url, title: info.title, loading: info.loading, canGoBack: info.canGoBack, canGoForward: info.canGoForward });
    loadFavicon(rec);
  }

  async function attachTab(targetId: string, session: CdpSession): Promise<void> {
    const rec = ensureRecord(targetId);
    const id = rec.id;
    const events = eventStore?.attach(id, session);
    const offCert = await watchCertificateErrors(session, () => deps.settings().ignoreLocalCertErrors);
    const interceptor = createInterceptor(session, rules, {
      enable: () => session.send("Fetch.enable", {}),
      release: () => session.send("Fetch.disable", {}),
    });
    const offPage = watchPage(session, {
      onDialog: (d) => {
        const info = { kind: d.type, message: d.message, ...(d.defaultPrompt ? { defaultPrompt: d.defaultPrompt } : {}) };
        dialogs.set(id, info);
        emit({ type: "dialog", tab: id, ...info });
        emitTabs();
      },
      onFileChooser: (f) => {
        const chooser = rememberChooser(id, f.backendNodeId);
        emit({ type: "fileChooser", tab: id, id: chooser, multiple: f.multiple });
      },
    });
    const offClosed = session.on("Page.javascriptDialogClosed", () => {
      if (dialogs.delete(id)) emitTabs();
    });
    const offEntries: Array<() => void> = [];
    if (events) {
      offEntries.push(events.console.on("entry", (e: unknown) => emit({ type: "console", tab: id, entry: e })));
      offEntries.push(events.network.on("entry", (e: unknown) => emit({ type: "network", tab: id, entry: e })));
      let preserve = events.console.preserve || events.network.preserve;
      const onPreserve = () => {
        // Both flags are set one after the other; only a change of the tab's flag is told.
        const on = events.console.preserve || events.network.preserve;
        if (on === preserve) return;
        preserve = on;
        emit({ type: "preserve", tab: id, on });
      };
      for (const kind of ["console", "network"] as const) {
        offEntries.push(events[kind].on("clear", () => emit({ type: "logsCleared", tab: id, kind })));
        offEntries.push(events[kind].on("preserve", onPreserve));
      }
    }
    perTab.set(id, { offs: [offCert, offPage, offClosed, ...offEntries], interceptor, session });
    for (const l of [...attachListeners]) {
      try {
        await l(id, session);
      } catch (e) {
        deps.log.warn(`onTabAttach listener failed: ${(e as Error).message}`);
      }
    }
  }

  function dropTab(targetId: string): void {
    const rec = registry.byTarget(targetId);
    if (!rec) return;
    const t = perTab.get(rec.id);
    if (t) {
      for (const off of t.offs) off();
      t.interceptor.dispose();
      perTab.delete(rec.id);
    }
    eventStore?.drop(rec.id);
    emulations.delete(rec.id);
    dialogs.delete(rec.id);
    provisional.delete(rec.id);
    for (const [k, v] of choosers) if (v.tab === rec.id) choosers.delete(k);
    for (const [k, v] of selects) if (v.tab === rec.id) selects.delete(k);
    registry.remove(rec.id);
  }

  /** Opens through cdp; a local address loads after the tab's certificate handler is in place (via about:blank). */
  async function cdpOpen(t: BrowserTabs, url: string, activate: boolean, owner: { owner: string; openedBy: OpenedBy }): Promise<TabRecord> {
    pending = owner;
    let info: TabInfo;
    try {
      if (!isLocalHost(url)) info = await t.open(url, { activate });
      else {
        info = await t.open("about:blank", { activate });
        await t.navigate(info.id, url);
      }
    } finally {
      pending = undefined;
    }
    return ensureRecord(info.id);
  }

  function teardown(): void {
    saveEnabled = false;
    for (const off of offs) off();
    offs = [];
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = undefined;
    for (const [, t] of perTab) {
      for (const off of t.offs) off();
      t.interceptor.dispose();
    }
    perTab.clear();
    eventStore?.clear();
    eventStore = undefined;
    emulations.clear();
    pausedReasons.clear();
    dialogs.clear();
    favicons.clear();
    choosers.clear();
    selects.clear();
    provisional.clear();
    registry.reset();
    tabs = undefined;
    clipboard = undefined;
    clipboardContext = undefined;
    const c = client;
    client = undefined;
    launched = undefined;
    try {
      c?.close();
    } catch {
      // closing
    }
    releaseLock(profile);
  }

  async function warnProfileSize(): Promise<void> {
    const bytes = await dirBytes(join(profile, "Default", "Service Worker"), Date.now() + SW_WALK_CAP_MS);
    if (bytes === undefined || bytes <= (hooks.warnBytes ?? SW_WARN_BYTES)) return;
    deps.notify("browser", { body: `Browser Service Worker storage is ${formatBytes(bytes)}. Settings > Browser > Clear site data... frees it.` });
  }

  async function restore(t: BrowserTabs, items: SavedTab[], active: number): Promise<void> {
    const targets: string[] = [];
    for (const item of items) {
      try {
        const rec = await cdpOpen(t, item.url, false, { owner: item.owner, openedBy: item.openedBy });
        registry.update(rec.id, { owner: item.owner, openedBy: item.openedBy, pinned: item.pinned });
        targets.push(rec.targetId);
      } catch (e) {
        deps.log.warn(`could not reopen ${item.url}: ${(e as Error).message}`);
        targets.push("");
      }
    }
    const pick = targets[active] || [...targets].reverse().find(Boolean);
    if (pick) await t.activate(pick).catch(() => undefined);
  }

  async function startOnce(): Promise<void> {
    state = "starting";
    error = undefined;
    const s = deps.settings();
    mkdirSync(profile, { recursive: true });
    mkdirSync(deps.home, { recursive: true });
    let lockHeld = false;
    let browser: LaunchedBrowser | undefined;
    try {
      await acquireLock(profile, lockDeps);
      lockHeld = true;
      await killStaleBrowsers(profile, {
        find: hooks.findStale ?? ((sub) => findProcessesByCommandLine(sub)),
        kill: async (pid) => killTree(pid),
      });
      const exe = hooks.executable ? hooks.executable(s.executable) : resolveExecutable(s.executable, deps.isApproved).exe;
      const launchOpts: LaunchOptions = { executable: exe, profileDir: profile, hideAutomation: s.hideAutomation };
      browser = await (hooks.launch ?? launchBrowser)(launchOpts);
      let cdp: CdpClient;
      try {
        cdp = hooks.connect ? hooks.connect(browser) : createConnection(browser.transport);
      } catch (e) {
        await browser.stop().catch(() => undefined);
        browser = undefined;
        throw e;
      }
      launched = browser;
      client = cdp;
      capabilities = browser.capabilities;
      eventStore = createEventStore({ dir: spillDir });
      const sessions = createSessionManager(cdp);
      const t = await createTabs(cdp, { onAttach: attachTab, ignoreContext: (id) => id === clipboardContext, sessions });
      tabs = t;
      clipboard = createClipboardReader(cdp, (id) => {
        clipboardContext = id;
      });
      const preexisting = t.list().map((x) => x.id);
      for (const info of t.list()) applyInfo(info);
      offs.push(
        t.on("tab", (info) => {
          applyInfo(info);
          emitTabs();
          scheduleSave();
        }),
        t.on("closed", (id) => {
          dropTab(id);
          emitTabs();
          scheduleSave();
        }),
        t.on("activated", () => {
          emitTabs();
          scheduleSave();
        }),
        await watchDownloads(cdp, { downloadPath: ensureDownloads() }, (e) => void onDownload(e)),
      );
      const exited = browser.exited;
      const mine = browser;
      void exited.then(() => {
        if (launched === mine && !stopping) void onDeath();
      });
      const savedState = saved.load();
      if (savedState && savedState.tabs.length) await restore(t, savedState.tabs, savedState.active);
      for (const id of preexisting) {
        const rec = registry.byTarget(id);
        if (rec && (rec.url === "" || rec.url === "about:blank") && !rec.pinned) await t.close(id).catch(() => undefined);
      }
      if (registry.list().length === 0) registry.reset();
      saveEnabled = true;
      state = "running";
      emitTabs();
      void warnProfileSize().catch(() => undefined);
    } catch (e) {
      const b = browser;
      if (lockHeld) teardown();
      await b?.stop().catch(() => undefined);
      state = "failed";
      error = (e as Error).message;
      throw e;
    }
  }

  function ensureDownloads(): string {
    const dir = deps.downloadsDir();
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  async function onDownload(e: import("@kedalion/cdp").DownloadEvent): Promise<void> {
    const name = sanitiseFileName(basename(e.suggestedFilename || "")) || e.guid;
    if (e.state === "started") {
      emit({ type: "notice", text: `Downloading ${name}` });
      return;
    }
    if (e.state === "canceled") {
      await rm(e.path, { force: true }).catch(() => undefined);
      emit({ type: "download", path: e.path, state: "failed", error: `Download failed: ${name}` });
      return;
    }
    if (e.state !== "completed") return;
    const dir = deps.downloadsDir();
    let target = e.path;
    try {
      for (let i = 0; i < 5; i++) {
        const candidate = uniquePath(dir, name);
        try {
          await link(e.path, candidate);
          await unlink(e.path).catch(() => undefined);
          target = candidate;
          break;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        }
      }
    } catch {
      target = e.path;
    }
    emit({ type: "download", path: target, state: "done" });
    emit({ type: "notice", text: `Downloaded ${basename(target)}` });
  }

  async function onDeath(): Promise<void> {
    saved.flush();
    teardown();
    const { giveUp } = deaths.died();
    if (giveUp) {
      state = "failed";
      error = "The browser stopped repeatedly and was not restarted. Retry to start it again; your tabs are kept.";
      emit({ type: "error", message: error });
      return;
    }
    try {
      starting = startOnce().finally(() => {
        starting = undefined;
      });
      await starting;
      emit({ type: "notice", text: RESTARTED });
    } catch (e) {
      emit({ type: "error", message: (e as Error).message });
    }
  }

  const service: BrowserService = {
    ready() {
      if (state === "running" && tabs) return Promise.resolve();
      if (starting) return starting;
      stopping = false;
      if (state === "failed") deaths.reset();
      starting = startOnce().finally(() => {
        starting = undefined;
      });
      return starting;
    },

    async stop(opts) {
      const clean = opts?.clean ?? true;
      stopping = true;
      try {
        if (starting) await starting.catch(() => undefined);
        const b = launched;
        const t = tabs;
        if (!clean) saved.flush();
        saveEnabled = false;
        if (clean && t) await Promise.all(t.list().map((x) => t.close(x.id).catch(() => undefined)));
        if (clean) saved.clear();
        teardown();
        if (b) await Promise.race([b.stop().catch(() => undefined), new Promise<void>((r) => setTimeout(r, 2000))]);
        state = "stopped";
        error = undefined;
      } finally {
        stopping = false;
      }
    },

    status() {
      const caps = capabilities && { ...capabilities, devtoolsFrontend: capabilities.devtoolsFrontend && launched?.httpBase !== undefined };
      return { state, ...(error ? { error } : {}), ...(state === "running" && caps ? { capabilities: caps } : {}) };
    },

    resolveTab(caller, tab, kind: ResolveKind) {
      return registry.resolve(caller, tab, kind, activeId());
    },

    guard(tabId) {
      const d = dialogs.get(tabId);
      if (d) throw browserError("dialog_open", `A ${d.kind} dialog is open: "${d.message}". Answer it with browser_dialog or in the Browser view.`);
      if (pausedProbe(tabId)) throw browserError("paused", `Tab ${tabId} is paused for the user. Wait until the user resumes it.`);
    },
    setPausedProbe(fn) {
      pausedProbe = fn;
    },
    pausedInfo(id) {
      const paused = pausedProbe(id);
      const reason = pausedReasons.get(id);
      return { paused, ...(paused && reason ? { reason } : {}) };
    },
    notifyPaused(id, paused, reason) {
      if (paused && reason) pausedReasons.set(id, reason);
      else pausedReasons.delete(id);
      emit({ type: "paused", tab: id, paused, ...(paused && reason ? { reason } : {}) });
    },

    list: () => registry.list(),
    tabInfos,
    searchUrl: () => deps.settings().searchUrl,
    active: activeId,

    async openTab(caller, url, o = {}) {
      await service.ready();
      const t = requireTabs();
      const owner = ownerKey(caller);
      const openedBy: OpenedBy = o.openedBy ?? (owner === USER ? "user" : "mcp");
      const activate = o.activate ?? true;
      const plan = registry.planOpen(caller, { ...(o.newTab !== undefined ? { newTab: o.newTab } : {}), openedBy });
      if (plan.action === "new") {
        const rec = await cdpOpen(t, url, activate, { owner, openedBy });
        registry.update(rec.id, { owner, openedBy });
        return { tab: registry.get(rec.id) ?? rec, reused: false };
      }
      const rec = requireRec(plan.id);
      registry.update(rec.id, { owner, openedBy });
      const err = await t.navigate(rec.targetId, url);
      if (activate) await t.activate(rec.targetId);
      if (err) throw browserError("nav_failed", `Navigation failed in reused tab ${rec.id}: ${err}`);
      scheduleSave();
      emitTabs();
      return { tab: registry.get(rec.id) ?? rec, reused: true };
    },

    async navigate(id, url) {
      return requireTabs().navigate(requireRec(id).targetId, url);
    },
    async back(id) {
      await requireTabs().back(requireRec(id).targetId);
    },
    async forward(id) {
      await requireTabs().forward(requireRec(id).targetId);
    },
    async reload(id) {
      await requireTabs().reload(requireRec(id).targetId);
    },
    async stopLoading(id) {
      await requireTabs().stop(requireRec(id).targetId);
    },
    async activate(id) {
      await requireTabs().activate(requireRec(id).targetId);
    },

    async close(caller, id, force) {
      const rec = requireRec(id);
      registry.assertCanClose(caller, rec, force);
      await requireTabs().close(rec.targetId);
    },

    async closeStale(o) {
      const t = requireTabs();
      const closed: string[] = [];
      for (const { id } of registry.stale(activeId()).filter((s) => !o?.only || s.reason === "ended session")) {
        const rec = registry.get(id);
        if (!rec) continue;
        await t.close(rec.targetId).catch(() => undefined);
        closed.push(id);
      }
      return closed;
    },

    pin(caller, id, on, force) {
      registry.setPin(caller, id, on, force);
      emitTabs();
      scheduleSave();
    },

    session: (id) => requireTabs().session(requireRec(id).targetId),
    frames: (id) => requireTabs().frames(requireRec(id).targetId),
    frameSession: (id, frameId) => requireTabs().frameSession(requireRec(id).targetId, frameId),
    events: (id) => eventStore?.get(id),

    emulation: (id) => emulations.get(id) ?? null,
    async setEmulation(id, e) {
      requireRec(id);
      const session = perTab.get(id)?.session ?? service.session(id);
      if (e) emulations.set(id, e);
      else emulations.delete(id);
      await applyEmulation(session, e ?? {});
      emit({ type: "emulation", tab: id, emulation: e });
    },

    rules: () => rules,
    async setRules(next) {
      rules = next;
      for (const t of perTab.values()) t.interceptor.setRules(rules);
    },

    pendingDialog: (id) => dialogs.get(id),
    async answerDialog(id, accept, promptText) {
      if (!dialogs.has(id)) throw browserError("not_found", `Tab ${id} has no open dialog.`);
      await answerDialog(service.session(id), accept, promptText);
      if (dialogs.delete(id)) emitTabs();
    },

    rememberChooser,
    takeChooser(id) {
      const c = choosers.get(id);
      choosers.delete(id);
      return c;
    },
    rememberSelect(tab, nodeRef) {
      const id = String(nextId++);
      selects.set(id, { tab, nodeRef });
      return id;
    },
    takeSelect(id) {
      const s = selects.get(id);
      selects.delete(id);
      return s;
    },

    notifyWaiting(tabId, reason: WaitReason) {
      if (viewerShows === tabId) return;
      const key = `${tabId}:${reason}`;
      const now = deps.now();
      const last = waited.get(key);
      if (last !== undefined && now - last < WAIT_TOAST_MS) return;
      waited.set(key, now);
      deps.notify("browser", { body: WAITING_BODY, launch: WAITING_LAUNCH });
    },
    setViewerShows(tabId) {
      viewerShows = tabId;
    },

    profileWarning(caller) {
      const me = ownerKey(caller);
      const titles = new Set<string>();
      for (const rec of registry.list()) {
        if (rec.owner === USER || rec.owner === ANON || rec.owner === me || !deps.isLaunchLive(rec.owner)) continue;
        titles.add(deps.titleOf(rec.owner) ?? rec.owner);
      }
      if (titles.size === 0) return "";
      return `Warning: affects the whole browser profile; other sessions with tabs: ${[...titles].join(", ")}`;
    },

    launchEnded(launchId) {
      registry.launchEnded(launchId);
      emitTabs();
      scheduleSave();
    },

    async restoreTabs() {
      if (state === "running" || (saved.load()?.tabs.length ?? 0) > 0) await service.ready();
    },
    clearSavedTabs() {
      saved.clear();
    },

    async clearSiteData() {
      const wasRunning = state === "running";
      if (wasRunning) {
        saved.flush();
        stopping = true;
        const b = launched;
        teardown();
        if (b) await Promise.race([b.stop().catch(() => undefined), new Promise<void>((r) => setTimeout(r, 2000))]);
        state = "stopped";
        stopping = false;
      }
      const base = join(profile, "Default");
      let freed = 0;
      for (const name of ["Service Worker", "CacheStorage"]) {
        const dir = join(base, name);
        freed += (await dirBytes(dir, Date.now() + SW_WALK_CAP_MS)) ?? 0;
        rmSync(dir, { recursive: true, force: true });
      }
      if (wasRunning) await service.ready();
      emit({ type: "notice", text: `Cleared site data (${formatBytes(freed)} freed).` });
      return { freedBytes: freed };
    },

    scheduleClipboardSync() {
      if (!clipboard || copyTimer) return;
      copyTimer = setTimeout(() => {
        copyTimer = undefined;
        void clipboard
          ?.take()
          .then((text) => {
            if (text !== undefined) emit({ type: "clipboard", text });
          })
          .catch(() => undefined);
      }, hooks.copyDelayMs ?? COPY_DELAY_MS);
    },

    onEvent(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    onTabAttach(cb) {
      attachListeners.add(cb);
      return () => {
        attachListeners.delete(cb);
      };
    },

    downloadsDir: () => deps.downloadsDir(),
    client: () => (state === "running" ? client : undefined),
    httpBase: () => (state === "running" ? launched?.httpBase : undefined),
    home: () => deps.home,
  };

  function rememberChooser(tab: string, backendNodeId: number): string {
    const id = String(nextId++);
    choosers.set(id, { tab, backendNodeId });
    return id;
  }

  return service;
}
