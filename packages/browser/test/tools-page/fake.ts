import type { CdpSession } from "@kedalion/cdp";
import { AppError } from "@kedalion/contract";
import type { ToolCtx } from "@kedalion/mcp/context";
import { setBrowserService } from "../../src/holder";
import type { BrowserService, FrameRef, PageToolDeps, TabRecord, WaitReason } from "../../src/types";

export const NOW = 1_000_000_000;

export function rec(over: Partial<TabRecord> & { id: string }): TabRecord {
  return {
    targetId: `target-${over.id}`,
    url: "https://example.test/",
    title: "Example",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    owner: "L1",
    openedBy: "mcp",
    openedAt: NOW - 10_000,
    lastUsedAt: NOW - 5_000,
    pinned: null,
    ...over,
  };
}

export const ctxOf = (launchId: string | null): ToolCtx =>
  ({ caller: { launchId, projectId: null }, mctx: {}, callId: "c1", signal: new AbortController().signal, log: {} }) as unknown as ToolCtx;

export const deps = (over: Partial<PageToolDeps> = {}): PageToolDeps => ({
  titleOf: (id) => `Session ${id}`,
  isLaunchLive: (id) => id !== "DEAD",
  knowledgeHint: () => "",
  now: () => NOW,
  ...over,
});

export type Script = (method: string, params: any) => unknown;

export function fakeSession(script: Script = () => ({})): CdpSession & { calls: { method: string; params: any }[] } {
  const calls: { method: string; params: any }[] = [];
  return {
    calls,
    async send(method: string, params?: any) {
      calls.push({ method, params });
      return script(method, params);
    },
    on: () => () => {},
  } as CdpSession & { calls: { method: string; params: any }[] };
}

export interface FakeOpts {
  tabs?: TabRecord[];
  active?: string;
  session?: CdpSession;
  frames?: FrameRef[];
  dialogOn?: string;
  network?: any[];
  console?: any[];
  downloads?: string;
  max?: number;
}

export function fakeService(o: FakeOpts = {}) {
  const tabs = o.tabs ?? [];
  const notified: { tab: string; reason: WaitReason }[] = [];
  const closed: string[] = [];
  const opened: { caller: string | null; url: string; newTab?: boolean | undefined }[] = [];
  const navigated: { id: string; url: string }[] = [];
  const pins: { id: string; on: boolean; force: boolean }[] = [];
  let navError: string | undefined;
  let active = o.active;
  const session = o.session ?? fakeSession();
  const net = o.network ?? [{ id: 1, method: "GET", url: "https://example.test/", type: "document", status: 200, done: true }];
  const svc = {
    async ready() {},
    resolveTab(caller: string | null, tab: string | undefined) {
      if (tab) {
        const r = tabs.find((t) => t.id === tab);
        if (!r) throw new AppError("notfound", "unknown_tab", `Unknown tab: ${tab}. Use browser_tabs to list the tabs.`);
        return r;
      }
      if (caller === null) throw new AppError("invalid", "invalid_args", "pass tab=<id> (calls without a session id must name the tab)");
      const own = tabs.filter((t) => t.owner === caller);
      if (!own.length) throw new AppError("notfound", "no_tab", "you have no tab; use browser_open");
      return own[own.length - 1]!;
    },
    guard(id: string) {
      if (o.dialogOn === id) throw new AppError("invalid", "dialog_open", 'the page shows a confirm dialog "Sure?"');
    },
    list: () => tabs.filter((t) => !closed.includes(t.id)),
    active: () => active,
    async openTab(caller: string | null, url: string, opts?: { newTab?: boolean }) {
      opened.push({ caller, url, newTab: opts?.newTab });
      const own = tabs.filter((t) => t.owner === (caller ?? "anonymous") && t.pinned === null);
      if (!opts?.newTab && own.length) {
        const r = own[own.length - 1]!;
        r.url = url;
        return { tab: r, reused: true };
      }
      if (o.max !== undefined && tabs.length >= o.max) {
        const v = own[0];
        if (v) return { tab: v, reused: true };
      }
      const r = rec({ id: `t${tabs.length + 1}`, url, owner: caller ?? "anonymous" });
      tabs.push(r);
      active = r.id;
      return { tab: r, reused: false };
    },
    async navigate(id: string, url: string) {
      navigated.push({ id, url });
      return navError;
    },
    async back() {},
    async forward() {},
    async reload() {},
    async stopLoading() {},
    async close(caller: string | null, id: string, force: boolean) {
      const r = tabs.find((t) => t.id === id);
      if (!r) throw new AppError("notfound", "unknown_tab", `Unknown tab: ${id}`);
      if (!force && r.owner !== (caller ?? "anonymous")) throw new AppError("forbidden", "not_owner", `tab ${id} belongs to ${r.owner}; pass force=true only when the user asked`);
      closed.push(id);
    },
    pin(caller: string | null, id: string, on: boolean, force: boolean) {
      pins.push({ id, on, force });
      const r = tabs.find((t) => t.id === id)!;
      r.pinned = on ? (caller ?? "anonymous") : null;
    },
    session: () => session,
    frames: () => o.frames ?? [],
    frameSession: () => session,
    events: () => ({ console: { entries: (q: any) => (o.console ?? []).slice(-(q?.limit ?? 50)) }, network: { entries: () => net }, bytes: () => 0 }),
    notifyWaiting(tab: string, reason: WaitReason) {
      notified.push({ tab, reason });
    },
    downloadsDir: () => o.downloads ?? "",
  };
  setBrowserService(svc as unknown as BrowserService);
  return {
    svc,
    tabs,
    notified,
    closed,
    opened,
    navigated,
    pins,
    session,
    setNavError(e: string | undefined) {
      navError = e;
    },
  };
}
