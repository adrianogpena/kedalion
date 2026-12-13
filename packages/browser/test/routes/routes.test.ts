import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CdpSession, InterceptRule } from "@kedalion/cdp";
import { openDb } from "@kedalion/platform/sqlite";
import { browserMigrations, createBrowserStores } from "../../src/ext/g1";
import { browserRoutes, type RouteDeps } from "../../src/ext/g16";
import type { BrowserService, TabRecord } from "../../src/types";

const tab = (over: Partial<TabRecord> = {}): TabRecord => ({
  id: "t1",
  targetId: "T1",
  url: "https://app.example.com/home",
  title: "Home",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  owner: "user",
  openedBy: "user",
  openedAt: 0,
  lastUsedAt: 0,
  pinned: null,
  ...over,
});

interface Harness {
  routes: Map<string, (input: unknown) => Promise<any>>;
  calls: string[];
  sent: { method: string; params?: any }[];
  state: { searchUrl: string; rules: InterceptRule[]; emulation: any; paused: Set<string>; tabs: TabRecord[]; ready: () => Promise<void>; chooser?: { tab: string; backendNodeId: number } };
  deps: RouteDeps;
  stores: ReturnType<typeof createBrowserStores>;
}

function harness(opts: { files?: RouteDeps["files"]; confirm?: RouteDeps["confirm"]; knowledgeSites?: string[] } = {}): Harness {
  const calls: string[] = [];
  const sent: { method: string; params?: any }[] = [];
  const state: Harness["state"] = { searchUrl: "https://search.test/?q={q}", rules: [], emulation: null, paused: new Set(), tabs: [tab()], ready: async () => {} };
  const session: CdpSession = {
    async send(method, params) {
      sent.push({ method, params });
      if (method === "Network.getCookies") return { cookies: [{ name: "a", value: "1", domain: ".example.com", path: "/" }] };
      if (method === "Runtime.evaluate") return { result: { type: "number", value: 42 } };
      return {};
    },
    on: () => () => {},
  };
  const network = {
    preserve: false,
    entries: () => [
      { id: 1, requestId: "r1", method: "POST", url: "https://app.example.com/rpc", status: 200, type: "xhr", size: 1, done: true },
      { id: 2, requestId: "r2", method: "GET", url: "https://app.example.com/x", status: 200, type: "xhr", size: 1, done: true },
    ],
    recorded: (id: number) => (id === 1 ? { postData: '<operation>Order.fetch</operation>', body: "hello world" } : undefined),
    detail: async (id: number) => (id === 1 ? { id } : undefined),
    clear: () => calls.push("net.clear"),
  };
  const consoleLog = { preserve: false, clear: () => calls.push("console.clear") };
  const svc = {
    ready: async () => {
      calls.push("ready");
      await state.ready();
    },
    status: () => ({ state: "running" }),
    pausedInfo: (id: string) => ({ paused: state.paused.has(id) }),
    list: () => state.tabs,
    tabInfos: () => state.tabs,
    searchUrl: () => state.searchUrl,
    active: () => "t1",
    async openTab(caller: string | null, url: string, o: unknown) {
      calls.push(`open ${caller} ${url} ${JSON.stringify(o)}`);
      return { tab: tab({ url }), reused: false };
    },
    async navigate(id: string, url: string) {
      calls.push(`navigate ${id} ${url}`);
      return url;
    },
    back: async (id: string) => void calls.push(`back ${id}`),
    forward: async (id: string) => void calls.push(`forward ${id}`),
    reload: async (id: string) => void calls.push(`reload ${id}`),
    stopLoading: async (id: string) => void calls.push(`stop ${id}`),
    activate: async (id: string) => void calls.push(`activate ${id}`),
    async close(caller: string | null, id: string, force: boolean) {
      if (id === "t2") throw Object.assign(new Error("pinned"), { code: "tabs_pinned" });
      calls.push(`close ${caller} ${id} ${force}`);
    },
    closeStale: async (o?: { only?: string }) => {
      calls.push(`closeStale ${o?.only ?? "all"}`);
      return ["t9"];
    },
    pin: (caller: string | null, id: string, on: boolean, force: boolean) => void calls.push(`pin ${caller} ${id} ${on} ${force}`),
    session: () => session,
    events: (id: string) => (id === "t1" ? { console: consoleLog, network, bytes: () => 0 } : undefined),
    emulation: () => state.emulation,
    async setEmulation(_id: string, e: unknown) {
      state.emulation = e;
    },
    rules: () => state.rules,
    async setRules(r: InterceptRule[]) {
      state.rules = r;
    },
    takeChooser: (id: string) => (id === "c1" ? state.chooser : undefined),
    client: () => undefined,
    clearSiteData: async () => ({ freedBytes: 5 }),
    downloadsDir: () => mkdtempSync(join(tmpdir(), "routes-har-")),
  } as unknown as BrowserService;
  const db = openDb(":memory:");
  for (const m of browserMigrations()) m.up(db);
  const stores = createBrowserStores(db);
  const deps: RouteDeps = {
    service: () => svc,
    stores: () => stores,
    sockets: () => ({
      streamTicket: () => ({ ticket: "S1" }),
      devtoolsTicket: (t: string) => ({ ticket: "D1", url: `/devtools/${t}` }),
    }) as any,
    ...(opts.files ? { files: opts.files } : {}),
    ...(opts.confirm ? { confirm: opts.confirm } : {}),
    ...(opts.knowledgeSites ? { knowledgeSites: () => opts.knowledgeSites! } : {}),
  };
  const routes = new Map(browserRoutes(deps).map((r) => [r.def.id, async (input: unknown) => r.handler(input, { signal: new AbortController().signal, req: new Request("http://x") })]));
  return { routes, calls, sent, state, deps, stores };
}

const call = (h: Harness, id: string, input: unknown = {}) => {
  const r = h.routes.get(id);
  if (!r) throw new Error(`no route ${id}`);
  return r(input);
};
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as { kind: string; code: string; message: string };
  }
  throw new Error("expected an error");
};

const IDS = [
  "browser.tabs.list", "browser.tabs.open", "browser.tabs.close", "browser.tabs.closeMany", "browser.tabs.closeStale", "browser.tabs.activate",
  "browser.tabs.navigate", "browser.tabs.pin", "browser.openFile", "browser.eval", "browser.network.detail", "browser.network.ops",
  "browser.logs.clear", "browser.logs.preserve", "browser.har.export", "browser.cookies.list", "browser.cookies.delete", "browser.cookies.clear",
  "browser.cookies.set", "browser.storage.list", "browser.storage.set", "browser.storage.remove", "browser.storage.clear", "browser.storage.clearOrigin",
  "browser.site.list", "browser.site.set", "browser.site.remove", "browser.favorites.get", "browser.favorites.set", "browser.rules.get", "browser.rules.set",
  "browser.emulation.get", "browser.emulation.set", "browser.status", "browser.clearSiteData", "browser.fileChooser.answer", "browser.devtools.ticket",
  "browser.stream.ticket", "browser.debugger.resume",
];

describe("route table", () => {
  test("every browser.* route id of the spec is present once", () => {
    const h = harness();
    expect([...h.routes.keys()].sort()).toEqual([...IDS].sort());
  });
});

describe("start and errors", () => {
  test("a route starts the browser lazily; status and stores do not", async () => {
    const h = harness();
    await call(h, "browser.tabs.list");
    expect(h.calls).toEqual(["ready"]);
    h.calls.length = 0;
    await call(h, "browser.status");
    await call(h, "browser.favorites.get");
    expect(h.calls).toEqual([]);
  });

  test("a failed start is browserUnavailable", async () => {
    const h = harness();
    h.state.ready = async () => {
      throw new Error("no executable");
    };
    const e = await fails(call(h, "browser.tabs.list"));
    expect([e.kind, e.code, e.message]).toEqual(["internal", "browserUnavailable", "The browser is not running"]);
  });

  test("no service installed is browserUnavailable", async () => {
    const h = harness();
    const routes = browserRoutes({ ...h.deps, service: () => { throw new Error("not started"); } });
    const e = await fails(Promise.resolve(routes.find((r) => r.def.id === "browser.tabs.list")!.handler({}, {} as any)));
    expect(e.code).toBe("browserUnavailable");
  });

  test("invalid input is badRequest", async () => {
    const h = harness();
    for (const [id, input] of [
      ["browser.tabs.close", {}],
      ["browser.tabs.activate", { id: 5 }],
      ["browser.tabs.navigate", { id: "t1" }],
      ["browser.tabs.navigate", { id: "t1", url: "a.com", action: "back" }],
      ["browser.logs.clear", { tab: "t1", kind: "dom" }],
      ["browser.cookies.list", { tab: "t1", scope: "x" }],
      ["browser.storage.set", { tab: "t1", kind: "indexeddb", key: "k", value: "v" }],
      ["browser.tabs.list", { extra: 1 }],
    ] as const) {
      const e = await fails(call(h, id, input));
      expect([id, e.kind, e.code, e.message]).toEqual([id, "invalid", "badRequest", "Invalid request."]);
    }
  });

  test("an unknown tab is unknownTab", async () => {
    const h = harness();
    for (const [id, input] of [
      ["browser.tabs.close", { id: "t9" }],
      ["browser.tabs.activate", { id: "t9" }],
      ["browser.eval", { tab: "t9", expression: "1" }],
      ["browser.cookies.list", { tab: "t9", scope: "page" }],
      ["browser.emulation.get", { tab: "t9" }],
      ["browser.devtools.ticket", { tab: "t9" }],
    ] as const) {
      const e = await fails(call(h, id, input));
      expect([id, e.kind, e.code, e.message]).toEqual([id, "notfound", "unknownTab", "Unknown tab."]);
    }
  });
});

describe("tabs", () => {
  test("list, open, close, closeMany, closeStale, activate, navigate, pin", async () => {
    const h = harness();
    expect(await call(h, "browser.tabs.list")).toMatchObject({ active: "t1", tabs: [{ id: "t1" }] });
    await call(h, "browser.tabs.open", { url: "example.com" });
    await call(h, "browser.tabs.close", { id: "t1", force: true });
    expect(await call(h, "browser.tabs.closeStale")).toEqual({ closed: ["t9"] });
    expect(h.calls.at(-1)).toBe("closeStale all");
    await call(h, "browser.tabs.closeStale", { only: "ended" });
    expect(h.calls.at(-1)).toBe("closeStale ended");
    h.calls.pop();
    h.calls.splice(h.calls.indexOf("closeStale all"), 1);
    await call(h, "browser.tabs.activate", { id: "t1" });
    await call(h, "browser.tabs.navigate", { id: "t1", url: "localhost:3000/a" });
    await call(h, "browser.tabs.navigate", { id: "t1", action: "reload" });
    await call(h, "browser.tabs.pin", { id: "t1", on: true });
    expect(h.calls.filter((c) => c !== "ready")).toEqual([
      'open user https://example.com {"activate":true,"openedBy":"user","newTab":true}',
      "close user t1 true",
      "activate t1",
      "navigate t1 http://localhost:3000/a",
      "reload t1",
      "pin user t1 true false",
    ]);
  });

  test("open without a url or with empty text opens about:blank", async () => {
    const h = harness();
    await call(h, "browser.tabs.open", {});
    expect(h.calls.at(-1)).toContain("about:blank");
    await call(h, "browser.tabs.open", { url: "   " });
    expect(h.calls.at(-1)).toContain("about:blank");
  });

  test("free text opens a search: {q} replaced, else the text appended", async () => {
    const h = harness();
    await call(h, "browser.tabs.open", { url: "not an address" });
    expect(h.calls.at(-1)).toContain("https://search.test/?q=not%20an%20address");
    h.state.searchUrl = "https://duck.test/?q=";
    await call(h, "browser.tabs.navigate", { id: "t1", url: "a&b" });
    expect(h.calls.at(-1)).toBe("navigate t1 https://duck.test/?q=a%26b");
    await call(h, "browser.tabs.navigate", { id: "t1", url: "example.com/x" });
    expect(h.calls.at(-1)).toBe("navigate t1 https://example.com/x");
  });

  test("a blocked scheme is still invalid_url", async () => {
    const h = harness();
    expect((await fails(call(h, "browser.tabs.open", { url: "javascript:alert(1)" }))).code).toBe("invalid_url");
    expect((await fails(call(h, "browser.tabs.open", { url: "about:config" }))).code).toBe("invalid_url");
  });

  test("closeMany reports per-tab errors and never closes a pinned tab", async () => {
    const h = harness();
    h.state.tabs = [tab(), tab({ id: "t2" }), tab({ id: "t3", pinned: "user" })];
    const r = await call(h, "browser.tabs.closeMany", { ids: ["t1", "t2", "t3", "t7"], force: true });
    expect(r.closed).toEqual(["t1"]);
    expect(r.errors.map((e: any) => [e.id, e.code])).toEqual([["t2", "tabs_pinned"], ["t3", "pinned"], ["t7", "unknownTab"]]);
    expect(h.calls.some((c) => c.includes("close user t3"))).toBe(false);
  });

  test("close still closes a pinned tab", async () => {
    const h = harness();
    h.state.tabs = [tab({ id: "t3", pinned: "user" })];
    await call(h, "browser.tabs.close", { id: "t3" });
    expect(h.calls.at(-1)).toBe("close user t3 false");
  });
});

describe("openFile", () => {
  const filesFor = (real: string) => () => ({ fs: { locate: async () => ({ real }) } }) as any;

  test("opens a user tab on the file address", async () => {
    const dir = mkdtempSync(join(tmpdir(), "routes-file-"));
    const file = join(dir, "a b.html");
    writeFileSync(file, "<p>x</p>");
    const h = harness({ files: filesFor(file) });
    const r = await call(h, "browser.openFile", { root: "r1", path: "a b.html" });
    expect(r.tab.url.startsWith("file:///")).toBe(true);
    expect(r.tab.url).toContain("a%20b.html");
    expect(h.calls.at(-1)).toContain('"openedBy":"user"');
    expect(h.calls.at(-1)).toContain("open user file:///");
  });

  test("a folder, a missing file and a wrong extension are refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "routes-file-"));
    const exe = join(dir, "a.exe");
    writeFileSync(exe, "x");
    const folder = await fails(call(harness({ files: filesFor(dir) }), "browser.openFile", { root: "r1", path: "d" }));
    expect([folder.code, folder.message]).toEqual(["invalid_url", `${dir} is a folder; open a file`]);
    const ext = await fails(call(harness({ files: filesFor(exe) }), "browser.openFile", { root: "r1", path: "a.exe" }));
    expect(ext.code).toBe("invalid_url");
    const missing = await fails(call(harness({ files: filesFor(join(dir, "none.html")) }), "browser.openFile", { root: "r1", path: "none.html" }));
    expect(missing.code).toBe("not_found");
  });

  test("files errors pass through; empty input is badRequest", async () => {
    const h = harness({ files: () => ({ fs: { locate: async () => { throw Object.assign(new Error("x"), { code: "outsideRoot" }); } } }) as any });
    expect((await fails(call(h, "browser.openFile", { root: "r1", path: "../x" }))).code).toBe("outsideRoot");
    expect((await fails(call(h, "browser.openFile", { root: "", path: "a" }))).code).toBe("badRequest");
  });
});

describe("page routes", () => {
  test("eval returns the described result", async () => {
    const h = harness();
    expect(await call(h, "browser.eval", { tab: "t1", expression: "6*7" })).toEqual({ ok: true, text: "42", type: "number", value: 42 });
  });

  test("network detail, ops and logs", async () => {
    const h = harness();
    expect(await call(h, "browser.network.detail", { tab: "t1", id: 1 })).toEqual({ detail: { id: 1 } });
    expect(await call(h, "browser.network.detail", { tab: "t1", id: 2 })).toEqual({ detail: null });
    const ops = await call(h, "browser.network.ops", { tab: "t1", text: "hello" });
    expect(ops.ops["1"]).toBe("rpc: Order.fetch");
    expect(ops.matches).toEqual([1]);
    expect((await call(h, "browser.network.ops", { tab: "t1" })).matches).toBeNull();
    await call(h, "browser.logs.clear", { tab: "t1", kind: "network" });
    await call(h, "browser.logs.preserve", { tab: "t1", kind: "console", on: true });
    expect(h.calls).toContain("net.clear");
    const events = h.deps.service().events("t1")!;
    expect([events.console.preserve, events.network.preserve]).toEqual([true, true]);
  });

  test("eval on a paused tab answers at once without evaluating", async () => {
    const h = harness();
    h.state.paused.add("t1");
    expect(await call(h, "browser.eval", { tab: "t1", expression: "1" })).toEqual({ ok: false, type: "error", text: "page is paused at a breakpoint; use browser_debugger_eval or browser_debugger_step" });
    expect(h.sent.filter((s) => s.method === "Runtime.evaluate")).toEqual([]);
  });

  test("har export writes a file", async () => {
    const h = harness();
    const r = await call(h, "browser.har.export", { tab: "t1" });
    expect(r.count).toBe(2);
    expect(r.path.endsWith(".har")).toBe(true);
  });

  test("fileChooser answer sets the files; an unknown id is badRequest", async () => {
    const h = harness();
    h.state.chooser = { tab: "t1", backendNodeId: 7 };
    await call(h, "browser.fileChooser.answer", { tab: "t1", id: "c1", paths: ["C:/a.txt"] });
    expect(h.sent.at(-1)).toEqual({ method: "DOM.setFileInputFiles", params: { files: ["C:/a.txt"], backendNodeId: 7 } });
    expect((await fails(call(h, "browser.fileChooser.answer", { tab: "t1", id: "zz", paths: [] }))).message).toBe("Unknown file chooser");
  });

  test("debugger resume sends Debugger.resume for a paused tab and refuses otherwise", async () => {
    const h = harness();
    expect((await fails(call(h, "browser.debugger.resume", { tab: "t1" }))).code).toBe("badRequest");
    h.state.paused.add("t1");
    expect(await call(h, "browser.debugger.resume", { tab: "t1" })).toEqual({ ok: true });
    expect(h.sent.at(-1)?.method).toBe("Debugger.resume");
    expect((await fails(call(h, "browser.debugger.resume", { tab: "t9" }))).code).toBe("unknownTab");
  });

  test("status, tickets", async () => {
    const h = harness();
    expect(await call(h, "browser.status")).toEqual({ state: "running" });
    expect(await call(h, "browser.stream.ticket")).toEqual({ ticket: "S1" });
    expect(await call(h, "browser.devtools.ticket", { tab: "t1" })).toEqual({ ticket: "D1", url: "/devtools/t1" });
  });
});

describe("cookies and storage", () => {
  test("cookies list, set and delete go to the page session", async () => {
    const h = harness();
    expect((await call(h, "browser.cookies.list", { tab: "t1", scope: "page" })).cookies[0].name).toBe("a");
    await call(h, "browser.cookies.delete", { tab: "t1", name: "a", domain: ".example.com", path: "/" });
    await call(h, "browser.cookies.set", { tab: "t1", cookie: { name: "n", value: "v", sameSite: "Lax" } });
    expect(h.sent.map((s) => s.method)).toContain("Network.deleteCookies");
    expect(h.sent.map((s) => s.method)).toContain("Network.setCookie");
  });

  test("all-cookies scope with no browser client is browserUnavailable", async () => {
    const h = harness();
    expect((await fails(call(h, "browser.cookies.list", { tab: "t1", scope: "all" }))).code).toBe("browserUnavailable");
  });

  test("a page without web storage is noWebStorage", async () => {
    const h = harness();
    h.state.tabs = [tab({ url: "about:blank" })];
    for (const [id, input] of [
      ["browser.storage.list", { tab: "t1" }],
      ["browser.storage.set", { tab: "t1", kind: "local", key: "k", value: "v" }],
      ["browser.storage.remove", { tab: "t1", kind: "session", key: "k" }],
      ["browser.storage.clear", { tab: "t1", kind: "indexeddb" }],
      ["browser.storage.clearOrigin", { tab: "t1" }],
    ] as const) {
      const e = await fails(call(h, id, input));
      expect([id, e.kind, e.code, e.message]).toEqual([id, "invalid", "noWebStorage", "This page has no web storage."]);
    }
  });

  test("storage set and clearOrigin on a web page", async () => {
    const h = harness();
    await call(h, "browser.storage.set", { tab: "t1", kind: "local", key: "k", value: "v" });
    await call(h, "browser.storage.clearOrigin", { tab: "t1", includeCache: true });
    expect(h.sent.length).toBeGreaterThan(1);
  });

  test("clearSiteData asks first when a confirm is given", async () => {
    const asked: string[] = [];
    const no = harness({ confirm: async (q) => (asked.push(q.title), { ok: false }) });
    expect(await call(no, "browser.clearSiteData")).toEqual({ freedBytes: 0, cancelled: true });
    const yes = harness({ confirm: async () => ({ ok: true }) });
    expect(await call(yes, "browser.clearSiteData")).toEqual({ freedBytes: 5 });
    expect(asked).toEqual(["Clear site data?"]);
    expect(yes.calls).toEqual([]);
  });
});

describe("favorites", () => {
  test("get and set; over 500 or a non-http entry is badRequest", async () => {
    const h = harness();
    await call(h, "browser.favorites.set", { favorites: ["https://a.com/", "http://b.com/"] });
    expect(await call(h, "browser.favorites.get")).toEqual({ favorites: ["https://a.com/", "http://b.com/"] });
    await call(h, "browser.favorites.set", { favorites: Array.from({ length: 500 }, (_, i) => `https://a.com/${i}`) });
    const over = await fails(call(h, "browser.favorites.set", { favorites: Array.from({ length: 501 }, (_, i) => `https://a.com/${i}`) }));
    expect(over.code).toBe("badRequest");
    expect((await fails(call(h, "browser.favorites.set", { favorites: ["file:///C:/a.html"] }))).code).toBe("badRequest");
    expect((await call(h, "browser.favorites.get")).favorites).toHaveLength(500);
  });
});

describe("rules", () => {
  const rule = (id: string, over: object = {}) => ({ id, pattern: "*/api/*", action: "block", ...over });

  test("set normalises, keeps hits by id and replies the stored rules", async () => {
    const h = harness();
    h.state.rules = [{ id: "r1", enabled: true, pattern: "x", action: "block", hits: 4 }];
    const r = await call(h, "browser.rules.set", { rules: [rule("r1"), rule("r2", { action: "mock", status: 404, delayMs: 999_999, headers: { A: "b", C: 1 } })] });
    expect(r.rules[0]).toMatchObject({ id: "r1", enabled: true, hits: 4 });
    expect(r.rules[1]).toMatchObject({ id: "r2", status: 404, delayMs: 60_000, headers: { A: "b" } });
    expect(await call(h, "browser.rules.get")).toEqual(r);
  });

  test("limits: 50 rules, status 100..599, id pattern action required, unique ids", async () => {
    const h = harness();
    await call(h, "browser.rules.set", { rules: Array.from({ length: 50 }, (_, i) => rule(`r${i}`)) });
    for (const rules of [
      Array.from({ length: 51 }, (_, i) => rule(`r${i}`)),
      [rule("a", { action: "mock", status: 99 })],
      [rule("a", { action: "mock", status: 600 })],
      [{ id: "a", pattern: "x" }],
      [{ id: "a", action: "block" }],
      [{ pattern: "x", action: "block" }],
      [rule("a"), rule("a")],
    ]) {
      expect((await fails(call(h, "browser.rules.set", { rules }))).code).toBe("badRequest");
    }
    expect(h.state.rules).toHaveLength(50);
  });
});

describe("emulation", () => {
  test("set from a preset keeps the tool-set cache and network flags; null resets", async () => {
    const h = harness();
    h.state.emulation = { cacheDisabled: true, network: "slow3g" };
    const r = await call(h, "browser.emulation.set", { tab: "t1", emulation: { preset: "iphone-14", locale: "pt-BR" } });
    expect(r.emulation).toMatchObject({ preset: "iphone-14", width: 390, locale: "pt-BR", cacheDisabled: true, network: "slow3g" });
    expect((await call(h, "browser.emulation.get", { tab: "t1" })).emulation).toEqual(r.emulation);
    expect(await call(h, "browser.emulation.set", { tab: "t1", emulation: null })).toEqual({ emulation: null });
    expect((await call(h, "browser.emulation.get", { tab: "t1" })).emulation).toBeNull();
  });

  test("sizes clamp, a lone width is ignored, an unknown preset is badRequest", async () => {
    const h = harness();
    const r = await call(h, "browser.emulation.set", { tab: "t1", emulation: { width: 99999, height: 600, dpr: 50 } });
    expect(r.emulation).toMatchObject({ width: 10000, height: 600, dpr: 10, mobile: false });
    const lone = await call(h, "browser.emulation.set", { tab: "t1", emulation: { width: 500 } });
    expect(lone.emulation).toBeNull();
    expect((await fails(call(h, "browser.emulation.set", { tab: "t1", emulation: { preset: "nokia" } }))).code).toBe("badRequest");
  });
});

describe("site knowledge", () => {
  const O = "https://app.example.com";

  test("set, list and remove notes, targets and extractors", async () => {
    const h = harness();
    await call(h, "browser.site.set", { kind: "note", origin: O, name: "login", value: "Use the SSO button" });
    await call(h, "browser.site.set", { kind: "target", origin: O, name: "save", value: { text: "Save" } });
    await call(h, "browser.site.set", { kind: "extractor", origin: O, name: "row", value: [{ name: "title", target: "save" }] });
    const list = await call(h, "browser.site.list");
    expect(list.origins).toHaveLength(1);
    expect(list.origins[0]).toMatchObject({ origin: O, notes: [{ name: "login", text: "Use the SSO button" }], targets: [{ name: "save", text: "Save" }], extractors: [{ name: "row", fields: [{ name: "title", target: "save" }] }] });
    expect(await call(h, "browser.site.remove", { kind: "note", origin: O, name: "login" })).toEqual({ removed: 1 });
    expect(await call(h, "browser.site.remove", { origin: O })).toEqual({ removed: 2 });
    expect((await call(h, "browser.site.list")).origins).toEqual([]);
  });

  test("validation: origin, note limits, secrets, target shape, extractor target, name without kind", async () => {
    const h = harness();
    expect((await fails(call(h, "browser.site.set", { kind: "note", origin: "app.example.com", name: "n", value: "x" }))).code).toBe("badRequest");
    expect((await fails(call(h, "browser.site.set", { kind: "note", origin: O, name: "n", value: 5 }))).code).toBe("badRequest");
    expect((await fails(call(h, "browser.site.set", { kind: "note", origin: O, name: "n", value: "x".repeat(501) }))).code).toBe("invalid_args");
    expect((await fails(call(h, "browser.site.set", { kind: "target", origin: O, name: "t", value: { text: "a", selector: "b" } }))).code).toBe("badRequest");
    expect((await fails(call(h, "browser.site.set", { kind: "extractor", origin: O, name: "e", value: [{ name: "a", target: "missing" }] }))).code).toBe("not_found");
    expect((await fails(call(h, "browser.site.remove", { origin: O, name: "x" }))).code).toBe("badRequest");
  });

  test("with knowledgeSites an origin outside the list is forbidden", async () => {
    const h = harness({ knowledgeSites: ["https://other.example.com"] });
    const e = await fails(call(h, "browser.site.set", { kind: "note", origin: O, name: "n", value: "x" }));
    expect([e.kind, e.code]).toEqual(["forbidden", "forbidden"]);
    const ok = harness({ knowledgeSites: ["https://*.example.com"] });
    await call(ok, "browser.site.set", { kind: "note", origin: O, name: "n", value: "x" });
  });
});
