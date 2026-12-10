import type { CdpClient, CdpSession } from "./client";
import { createSessionManager, type SessionManager, type SessionNode } from "./session-manager";

export interface TabInfo {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  openerId?: string;
}

export type TabsEvent = "tab" | "closed" | "activated";

export interface TabsOptions {
  /** Called once per attached tab, before the tab is announced. */
  onAttach?: (id: string, session: CdpSession) => void | Promise<void>;
  /** Pages of a browser context this returns true for are not tabs. */
  ignoreContext?: (browserContextId: string) => boolean;
  /** Session manager to share (with the logs, the debugger, the screencast); created when omitted. */
  sessions?: SessionManager;
}

export interface BrowserTabs {
  list(): TabInfo[];
  open(url: string, opts?: { activate?: boolean }): Promise<TabInfo>;
  close(id: string): Promise<void>;
  activate(id: string): Promise<void>;
  /** Resolves with the navigation errorText (e.g. net::ERR_NAME_NOT_RESOLVED) when the load failed to start. */
  navigate(id: string, url: string): Promise<string | undefined>;
  back(id: string): Promise<void>;
  forward(id: string): Promise<void>;
  reload(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  session(id: string): CdpSession;
  /** Cross-origin iframes of the tab (each runs in its own target); `id` is the child session id. */
  frames(id: string): { id: string; url: string }[];
  /** Session of one iframe from `frames`; Runtime calls on it run inside that iframe. */
  frameSession(id: string, frameId: string): CdpSession;
  active(): string | undefined;
  on(event: "tab", cb: (tab: TabInfo) => void): () => void;
  on(event: "closed" | "activated", cb: (id: string) => void): () => void;
}

interface Tab {
  info: TabInfo;
  sessionId: string;
  /** Child sessions (iframes, workers) by session id, with a display label. */
  children: Map<string, string>;
  /** Target id of each child session. */
  childTargets: Map<string, string>;
}

const ENABLE = ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable", "DOM.enable"];
const CHILD_ENABLE = ["Runtime.enable", "Network.enable", "Log.enable"];
/** Events of child sessions that are fed to the tab's logs. */
const CHILD_EVENT = /^(Network\.|Runtime\.(consoleAPICalled|exceptionThrown)$|Log\.entryAdded$)/;

export async function createTabs(client: CdpClient, opts: TabsOptions = {}): Promise<BrowserTabs> {
  const sessions = opts.sessions ?? createSessionManager(client);
  const tabs = new Map<string, Tab>();
  const bySession = new Map<string, Tab>();
  const attaching = new Map<string, Promise<Tab | undefined>>();
  const handlers: Record<string, Set<(arg: any) => void>> = { tab: new Set(), closed: new Set(), activated: new Set() };
  let activeId: string | undefined;

  const emit = (event: TabsEvent, arg: unknown) => {
    for (const cb of [...handlers[event]!]) cb(arg);
  };
  const get = (id: string): Tab => {
    const tab = tabs.get(id);
    if (!tab) throw new Error(`Unknown tab ${id}`);
    return tab;
  };
  const snapshot = (tab: Tab): TabInfo => ({ ...tab.info });

  const refreshHistory = async (tab: Tab) => {
    try {
      const h = await client.send("Page.getNavigationHistory", undefined, tab.sessionId);
      tab.info.canGoBack = h.currentIndex > 0;
      tab.info.canGoForward = h.currentIndex < h.entries.length - 1;
    } catch {
      return;
    }
    emit("tab", snapshot(tab));
  };

  const setActive = (id: string | undefined) => {
    if (activeId === id) return;
    activeId = id;
    if (id) emit("activated", id);
  };

  const quiet = (m: string, params: object, sid: string) => client.send(m, params, sid).catch(() => undefined);

  const ownerOf = (parent: string | undefined): Tab | undefined => {
    if (!parent) return undefined;
    const direct = bySession.get(parent);
    if (direct) return direct;
    for (const tab of tabs.values()) if (tab.children.has(parent)) return tab;
    return undefined;
  };

  const adopt = (tab: Tab, node: SessionNode) => {
    if (tab.children.has(node.id)) return;
    tab.children.set(node.id, node.label);
    if (node.targetId) tab.childTargets.set(node.id, node.targetId);
    for (const m of CHILD_ENABLE) void quiet(m, {}, node.id);
  };

  sessions.on("attached", (node) => {
    const tab = ownerOf(node.parent);
    if (tab) adopt(tab, node);
  });
  sessions.on("detached", (node) => {
    for (const tab of tabs.values()) {
      tab.children.delete(node.id);
      tab.childTargets.delete(node.id);
    }
  });
  // An iframe target is attached before it has its address; keep the label current.
  client.on("Target.targetInfoChanged", (p) => {
    const info = p?.targetInfo;
    for (const tab of tabs.values())
      for (const [sid, tid] of tab.childTargets) if (tid === info?.targetId && tab.children.has(sid)) tab.children.set(sid, `${info.type ?? "target"} ${info.url ?? ""}`.trim());
  });

  const attach = (targetInfo: any): Promise<Tab | undefined> => {
    const id: string = targetInfo.targetId;
    if (targetInfo.type !== "page" || (targetInfo.browserContextId && opts.ignoreContext?.(targetInfo.browserContextId))) return Promise.resolve(undefined);
    const existing = attaching.get(id);
    if (existing) return existing;
    const p = (async () => {
      const sessionId = await sessions.attach(id);
      const tab: Tab = {
        sessionId,
        children: new Map(),
        childTargets: new Map(),
        info: {
          id,
          url: targetInfo.url ?? "",
          title: targetInfo.title ?? "",
          loading: false,
          canGoBack: false,
          canGoForward: false,
          ...(targetInfo.openerId ? { openerId: targetInfo.openerId } : {}),
        },
      };
      tabs.set(id, tab);
      bySession.set(sessionId, tab);
      for (const node of sessions.tree()) if (node.parent === sessionId) adopt(tab, node);
      await Promise.all(ENABLE.map((m) => client.send(m, {}, sessionId).catch(() => undefined)));
      const pageSession: CdpSession = {
        send: (m, params) => client.send(m, params, sessionId),
        on: (event, cb) =>
          client.on(event, (params, sid) => {
            if (sid === sessionId) cb(params);
            else if (sid && CHILD_EVENT.test(event) && tab.children.has(sid)) cb(params, tab.children.get(sid));
          }),
      };
      await opts.onAttach?.(id, pageSession);
      await refreshHistory(tab);
      emit("tab", snapshot(tab));
      if (!activeId || targetInfo.openerId) setActive(id);
      return tab;
    })().catch(() => {
      attaching.delete(id);
      tabs.delete(id);
      return undefined;
    });
    attaching.set(id, p);
    return p;
  };

  const remove = (id: string) => {
    attaching.delete(id);
    const tab = tabs.get(id);
    if (!tab) return;
    tabs.delete(id);
    bySession.delete(tab.sessionId);
    tab.children.clear();
    tab.childTargets.clear();
    emit("closed", id);
    if (activeId === id) {
      activeId = undefined;
      const next = [...tabs.keys()].pop();
      if (next) setActive(next);
    }
  };

  const update = (sessionId: string | undefined, patch: Partial<TabInfo>, history = false) => {
    const tab = sessionId ? bySession.get(sessionId) : undefined;
    if (!tab) return;
    Object.assign(tab.info, patch);
    emit("tab", snapshot(tab));
    if (history) void refreshHistory(tab);
  };

  client.on("Target.targetCreated", (p) => void attach(p.targetInfo));
  client.on("Target.targetInfoChanged", (p) => {
    const tab = tabs.get(p.targetInfo.targetId);
    if (!tab) return;
    tab.info.url = p.targetInfo.url;
    tab.info.title = p.targetInfo.title;
    emit("tab", snapshot(tab));
  });
  client.on("Target.targetDestroyed", (p) => remove(p.targetId));
  client.on("Page.frameStartedLoading", (_p, sid) => update(sid, { loading: true }));
  client.on("Page.frameStoppedLoading", (_p, sid) => update(sid, { loading: false }, true));
  client.on("Page.frameNavigated", (p, sid) => {
    if (p.frame?.parentId) return;
    update(sid, { url: p.frame.url }, true);
  });
  // Also fires for iframes (e.g. a sign-in frame calling pushState); only the main frame, whose id is the target id, moves the tab.
  client.on("Page.navigatedWithinDocument", (p, sid) => {
    const tab = sid ? bySession.get(sid) : undefined;
    if (!tab || (p.frameId && p.frameId !== tab.info.id)) return;
    update(sid, { url: p.url }, true);
  });

  await sessions.start();
  await Promise.all([...attaching.values()]);

  const step = async (id: string, delta: number) => {
    const tab = get(id);
    const h = await client.send("Page.getNavigationHistory", undefined, tab.sessionId);
    const entry = h.entries[h.currentIndex + delta];
    if (entry) await client.send("Page.navigateToHistoryEntry", { entryId: entry.id }, tab.sessionId);
  };

  const api: BrowserTabs = {
    list: () => [...tabs.values()].map(snapshot),
    active: () => activeId,
    async open(url, o = {}) {
      const { targetId } = await client.send("Target.createTarget", { url });
      let tab = await attach({ targetId, type: "page", url });
      if (!tab) tab = tabs.get(targetId);
      if (!tab) throw new Error("Could not open the tab");
      if (o.activate !== false) await api.activate(targetId);
      return snapshot(tab);
    },
    async close(id) {
      get(id);
      await client.send("Target.closeTarget", { targetId: id });
      remove(id);
    },
    async activate(id) {
      get(id);
      await client.send("Target.activateTarget", { targetId: id });
      setActive(id);
    },
    async navigate(id, url) {
      const r = await client.send("Page.navigate", { url }, get(id).sessionId);
      return typeof r?.errorText === "string" && r.errorText ? r.errorText : undefined;
    },
    back: (id) => step(id, -1),
    forward: (id) => step(id, 1),
    async reload(id) {
      await client.send("Page.reload", {}, get(id).sessionId);
    },
    async stop(id) {
      await client.send("Page.stopLoading", {}, get(id).sessionId);
    },
    session: (id) => client.session(get(id).sessionId),
    frames: (id) => [...get(id).children].filter(([, label]) => label === "iframe" || label.startsWith("iframe ")).map(([sid, label]) => ({ id: sid, url: label.slice("iframe ".length) })),
    frameSession(id, frameId) {
      if (!get(id).children.has(frameId)) throw new Error(`Unknown iframe ${frameId} in tab ${id}`);
      return client.session(frameId);
    },
    on(event: TabsEvent, cb: (arg: any) => void) {
      handlers[event]!.add(cb);
      return () => {
        handlers[event]!.delete(cb);
      };
    },
  };
  return api;
}
