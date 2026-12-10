import type { CdpSession, InterceptRule, NetworkDetail, NetworkEntry } from "@kedalion/cdp";
import type { ToolCtx } from "@kedalion/mcp/context";
import type { BrowserService, PageToolDeps, TabRecord } from "../../src/types";

export const tabRecord = (over: Partial<TabRecord> = {}): TabRecord => ({
  id: "t1",
  targetId: "T1",
  url: "https://app.example.com/home",
  title: "Home",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  owner: "L1",
  openedBy: "mcp",
  openedAt: 0,
  lastUsedAt: 0,
  pinned: null,
  ...over,
});

export const entry = (id: number, over: Partial<NetworkEntry> = {}): NetworkEntry => ({
  id,
  requestId: `r${id}`,
  method: "GET",
  url: `https://app.example.com/api/${id}`,
  status: 200,
  type: "xhr",
  size: 10,
  done: true,
  ...over,
});

export interface FakeLog {
  items: NetworkEntry[];
  details: Map<number, NetworkDetail>;
  recorded: Map<number, { postData?: string; body?: string }>;
  preserve: boolean;
}

export function fakeNetwork(items: NetworkEntry[], details: Record<number, NetworkDetail> = {}, recorded: Record<number, { postData?: string; body?: string }> = {}) {
  const state: FakeLog = {
    items,
    details: new Map(Object.entries(details).map(([k, v]) => [Number(k), v])),
    recorded: new Map(Object.entries(recorded).map(([k, v]) => [Number(k), v])),
    preserve: false,
  };
  const log = {
    get preserve() {
      return state.preserve;
    },
    set preserve(v: boolean) {
      state.preserve = v;
    },
    entries(o: { since?: number; limit?: number; filter?: { text?: string; method?: string; type?: string; failed?: boolean; status?: number } } = {}) {
      const f = o.filter ?? {};
      let out = state.items.filter(
        (e) =>
          (o.since === undefined || e.id > o.since) &&
          (!f.text || e.url.toLowerCase().includes(f.text.toLowerCase())) &&
          (f.type === undefined || e.type === f.type.toLowerCase()) &&
          (f.status === undefined || e.status === f.status) &&
          (f.failed === undefined || (!!e.failed || (e.status ?? 0) >= 400) === f.failed),
      );
      if (o.limit !== undefined && out.length > o.limit) out = out.slice(out.length - o.limit);
      return out;
    },
    async detail(id: number) {
      return state.details.get(id);
    },
    recorded(id: number) {
      return state.recorded.get(id);
    },
    clear() {},
    byteSize: () => 0,
    residentBodies: () => [],
    spill: () => 0,
    on: () => () => {},
    dispose() {},
  };
  return { log, state };
}

export interface FakeSessionCall {
  method: string;
  params?: any;
}

export function fakeSession(handlers: Record<string, (params: any) => any> = {}) {
  const calls: FakeSessionCall[] = [];
  const session: CdpSession = {
    async send(method, params) {
      calls.push({ method, params });
      const h = handlers[method];
      return h ? h(params) : {};
    },
    on: () => () => {},
  };
  return { session, calls };
}

export interface FakeServiceOpts {
  rec?: TabRecord;
  log?: ReturnType<typeof fakeNetwork>["log"];
  console?: { preserve: boolean };
  session?: CdpSession;
  client?: { send(method: string, params?: any): Promise<any> };
  home?: string;
  downloads?: string;
  warning?: string;
}

export function fakeService(o: FakeServiceOpts = {}) {
  let rules: InterceptRule[] = [];
  const emulation: { value: unknown } = { value: undefined };
  const consoleLog = o.console ?? { preserve: false };
  const svc = {
    ready: async () => {},
    resolveTab: () => o.rec ?? tabRecord(),
    events: () => (o.log ? { console: consoleLog, network: o.log, bytes: () => 0 } : undefined),
    session: () => o.session ?? fakeSession().session,
    client: () => o.client,
    frames: () => [{ id: "f1", url: "https://frame.example.com/x" }],
    home: () => o.home ?? ".",
    downloadsDir: () => o.downloads ?? ".",
    profileWarning: () => o.warning ?? "",
    rules: () => rules,
    setRules: async (next: InterceptRule[]) => {
      rules = next;
    },
    setEmulation: async (_id: string, e: unknown) => {
      emulation.value = e;
    },
  } as unknown as BrowserService;
  return { svc, emulation, consoleLog, getRules: () => rules };
}

export const ctx = { caller: { launchId: "L1", projectId: null } } as unknown as ToolCtx;
export const deps: PageToolDeps = { titleOf: () => undefined, isLaunchLive: () => true, knowledgeHint: () => "", now: () => new Date(2026, 11, 10, 9, 8, 7).getTime() };

export const textOf = (r: unknown): string => (typeof r === "string" ? r : ((r as { text: string }).text));
