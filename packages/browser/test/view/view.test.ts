import { describe, expect, test } from "bun:test";
import { createFakeClient, type CdpSession, type FakeClient } from "@kedalion/cdp";
import { decodeFrame, parseServerMsg } from "@kedalion/contract/browser-protocol";
import { createBrowserSockets, type BrowserSockets, type SocketLike } from "../../src/ext/g15";
import type { BrowserEvent, BrowserService, TabRecord } from "../../src/types";

const rec = (id: string, over: Partial<TabRecord> = {}): TabRecord => ({
  id,
  targetId: `target-${id}`,
  url: `https://x.test/${id}`,
  title: id,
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

interface FakeSession extends CdpSession {
  calls: { method: string; params: any }[];
  emit(event: string, params: any): void;
  results: Record<string, any>;
}

function fakeSession(): FakeSession {
  const listeners = new Map<string, Set<(p: any) => void>>();
  const s: FakeSession = {
    calls: [],
    results: {},
    async send(method, params) {
      s.calls.push({ method, params });
      return s.results[method] ?? {};
    },
    on(event, cb) {
      let set = listeners.get(event);
      if (!set) listeners.set(event, (set = new Set()));
      set.add(cb);
      return () => void set!.delete(cb);
    },
    emit(event, params) {
      for (const cb of [...(listeners.get(event) ?? [])]) cb(params);
    },
  };
  return s;
}

function harness() {
  let tabs = [rec("t1"), rec("t2")];
  let active: string | undefined = "t1";
  let handlers: Array<(e: BrowserEvent) => void> = [];
  const sessions = new Map<string, FakeSession>([["t1", fakeSession()], ["t2", fakeSession()]]);
  const client: FakeClient = createFakeClient({ "Target.attachToTarget": () => ({ sessionId: "S1" }) });
  const shows: Array<string | null> = [];
  const dialogs = new Map<string, { kind: string; message: string }>();
  const selects = new Map<string, { tab: string; nodeRef: string }>();
  const activated: string[] = [];
  const answers: unknown[][] = [];
  let clipboard = 0;
  let emu: any = null;
  const pausedTabs = new Map<string, { paused: boolean; reason?: string }>();
  const logs = { console: [{ id: 1 }, { id: 2 }], network: [{ id: 7 }] };
  const kept = { on: false };
  const svc = {
    ready: async () => {},
    list: () => tabs,
    tabInfos: () => tabs.map((t) => ({ ...t, label: { text: `by ${t.owner}`, ended: false }, ...(dialogs.has(t.id) ? { dialog: true } : {}) })),
    active: () => active,
    session: (id: string) => {
      const s = sessions.get(id);
      if (!s) throw new Error(`Unknown tab ${id}`);
      return s;
    },
    activate: async (id: string) => {
      activated.push(id);
      active = id;
    },
    onEvent: (cb: (e: BrowserEvent) => void) => {
      handlers.push(cb);
      return () => {
        handlers = handlers.filter((h) => h !== cb);
      };
    },
    setViewerShows: (t: string | null) => void shows.push(t),
    pendingDialog: (id: string) => dialogs.get(id),
    answerDialog: async (...a: unknown[]) => void answers.push(a),
    events: (id: string) => (id === "t1" ? { console: { preserve: kept.on, entries: () => logs.console }, network: { preserve: kept.on, entries: () => logs.network } } : undefined),
    emulation: () => emu,
    pausedInfo: (id: string) => pausedTabs.get(id) ?? { paused: false },
    scheduleClipboardSync: () => void clipboard++,
    rememberSelect: (tab: string, nodeRef: string) => {
      selects.set("s1", { tab, nodeRef });
      return "s1";
    },
    takeSelect: (id: string) => {
      const s = selects.get(id);
      selects.delete(id);
      return s;
    },
    status: () => ({ state: "running", capabilities: { channel: "port", devtoolsFrontend: true, trace: true } }),
    client: () => client,
  } as unknown as BrowserService;
  return {
    svc,
    sessions,
    client,
    shows,
    dialogs,
    pausedTabs,
    kept,
    activated,
    answers,
    emit: (e: BrowserEvent) => handlers.forEach((h) => h(e)),
    setTabs: (t: TabRecord[], a: string | undefined) => {
      tabs = t;
      active = a;
    },
    setEmu: (e: any) => (emu = e),
    clipboard: () => clipboard,
    listeners: () => handlers.length,
  };
}

function fakeWs(data: unknown): SocketLike & { sent: Array<string | Uint8Array>; closed?: [number | undefined, string | undefined]; buffered: number; texts(): any[] } {
  const ws = {
    data,
    sent: [] as Array<string | Uint8Array>,
    buffered: 0,
    closed: undefined as [number | undefined, string | undefined] | undefined,
    send(d: string | Uint8Array) {
      ws.sent.push(d);
      return 1;
    },
    close(code?: number, reason?: string) {
      ws.closed = [code, reason];
    },
    getBufferedAmount: () => ws.buffered,
    texts: () => ws.sent.filter((s): s is string => typeof s === "string").map((s) => JSON.parse(s)),
  };
  return ws;
}

let counter = 0;
const tickets = { issue: () => `tk${++counter}` };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const flush = () => wait(5);

function setup(opts: Parameters<typeof createBrowserSockets>[2] = { tabsMs: 20 }) {
  const h = harness();
  const sockets = createBrowserSockets(() => h.svc, tickets, opts);
  return { h, sockets };
}

function connect(sockets: BrowserSockets) {
  const ws = fakeWs({ kind: "stream" });
  sockets.handler.open(ws);
  return ws;
}
const send = (sockets: BrowserSockets, ws: SocketLike, msg: unknown) => sockets.handler.message(ws, JSON.stringify(msg));

describe("ticket upgrade", () => {
  const server = () => {
    const calls: unknown[] = [];
    return { calls, upgrade: (_req: Request, o: unknown) => (calls.push(o), true) };
  };

  test("a stream ticket upgrades once", () => {
    const { sockets } = setup();
    const { ticket } = sockets.streamTicket();
    const up = sockets.upgrades()["/api/browser/stream"]!;
    const s = server();
    expect(up(new Request(`http://x/api/browser/stream?t=${ticket}`), s)).toBeUndefined();
    expect(s.calls).toEqual([{ data: { kind: "stream" } }]);
    expect(up(new Request(`http://x/api/browser/stream?t=${ticket}`), s)!.status).toBe(401);
    expect(up(new Request("http://x/api/browser/stream"), s)!.status).toBe(401);
  });

  test("a ticket of the other kind is refused", () => {
    const { sockets } = setup();
    const { ticket } = sockets.streamTicket();
    expect(sockets.upgrades()["/api/browser/devtools"]!(new Request(`http://x/api/browser/devtools?t=${ticket}`), server())!.status).toBe(401);
  });

  test("an expired ticket is refused", () => {
    let now = 1000;
    const { sockets } = setup({ now: () => now });
    const { ticket } = sockets.streamTicket();
    now += 31_000;
    expect(sockets.upgrades()["/api/browser/stream"]!(new Request(`http://x/api/browser/stream?t=${ticket}`), server())!.status).toBe(401);
  });
});

describe("stream socket", () => {
  test("sends tabs at connect and the viewer's shown tab to the service", async () => {
    const { h, sockets } = setup();
    const ws = connect(sockets);
    await flush();
    const first = ws.texts()[0];
    expect(first.type).toBe("tabs");
    expect(first.tabs.map((t: TabRecord) => t.id)).toEqual(["t1", "t2"]);
    expect(first.active).toBe("t1");
    send(sockets, ws, { type: "visible", visible: true });
    expect(h.shows.at(-1)).toBe("t1");
    sockets.handler.close(ws);
    expect(h.shows.at(-1)).toBeNull();
    expect(h.listeners()).toBe(0);
  });

  test("connect sends the shown tab's emulation and paused state after tabs", async () => {
    const { h, sockets } = setup();
    h.setEmu({ preset: "phone" });
    h.pausedTabs.set("t1", { paused: true, reason: "breakpoint" });
    const ws = connect(sockets);
    await flush();
    expect(ws.texts().map((m) => m.type)).toEqual(["tabs", "emulation", "paused", "preserve"]);
    expect(ws.texts()[3]).toEqual({ type: "preserve", tab: "t1", on: false });
    expect(ws.texts()[1]).toEqual({ type: "emulation", tab: "t1", emulation: { preset: "phone" } });
    expect(ws.texts()[2]).toEqual({ type: "paused", tab: "t1", paused: true, reason: "breakpoint" });
  });

  test("a tab switch sends tabs, emulation and paused of the new tab; a paused event reaches every viewer", async () => {
    const { h, sockets } = setup();
    const a = connect(sockets);
    const b = connect(sockets);
    await flush();
    h.pausedTabs.set("t2", { paused: true, reason: "exception" });
    const n = a.texts().length;
    send(sockets, a, { type: "activate", tab: "t2" });
    await flush();
    expect(a.texts().slice(n).map((m) => m.type)).toEqual(["tabs", "emulation", "paused", "preserve"]);
    expect(a.texts().at(-2)).toEqual({ type: "paused", tab: "t2", paused: true, reason: "exception" });
    expect(a.texts().at(-1)).toEqual({ type: "preserve", tab: "t2", on: false });
    h.emit({ type: "paused", tab: "t1", paused: false });
    expect(a.texts().at(-1)).toEqual({ type: "paused", tab: "t1", paused: false });
    expect(b.texts().at(-1)).toEqual({ type: "paused", tab: "t1", paused: false });
  });

  test("the tabs message carries the label and the dialog flag from tabInfos", async () => {
    const { h, sockets } = setup({ tabsMs: 10 });
    h.dialogs.set("t2", { kind: "alert", message: "x" });
    const ws = connect(sockets);
    await flush();
    const first = ws.texts()[0];
    expect(first.tabs[0].label).toEqual({ text: "by user", ended: false });
    expect(first.tabs[0].dialog).toBeUndefined();
    expect(first.tabs[1].dialog).toBe(true);
  });

  test("tab changes are coalesced into one message per window", async () => {
    const { h, sockets } = setup({ tabsMs: 40 });
    const ws = connect(sockets);
    await flush();
    const before = ws.texts().filter((m) => m.type === "tabs").length;
    for (let i = 0; i < 5; i++) {
      h.setTabs([rec("t1", { title: `n${i}` }), rec("t2")], "t1");
      h.emit({ type: "tabs", tabs: [], active: "t1" });
    }
    await wait(80);
    const tabsMsgs = ws.texts().filter((m) => m.type === "tabs");
    expect(tabsMsgs.length).toBe(before + 1);
    expect(tabsMsgs.at(-1).tabs[0].title).toBe("n4");
  });

  test("console and network go only to the viewer of that tab with the pane open", async () => {
    const { h, sockets } = setup();
    const a = connect(sockets);
    const b = connect(sockets);
    await flush();
    send(sockets, a, { type: "panes", console: true, network: true });
    h.emit({ type: "console", tab: "t1", entry: { id: 3 } });
    h.emit({ type: "console", tab: "t2", entry: { id: 4 } });
    h.emit({ type: "network", tab: "t1", entry: { id: 8 } });
    const got = (ws: ReturnType<typeof fakeWs>) => ws.texts().filter((m) => m.type === "console" || m.type === "network");
    expect(got(a).map((m) => `${m.type}:${m.entry.id}`)).toEqual(["console:1", "console:2", "network:7", "console:3", "network:8"]);
    expect(got(b)).toEqual([]);
  });

  test("switching the tab sends the new tab's pending dialog and stops the old tab's logs", async () => {
    const { h, sockets } = setup();
    h.dialogs.set("t2", { kind: "alert", message: "hello" });
    const ws = connect(sockets);
    await flush();
    send(sockets, ws, { type: "panes", console: true });
    send(sockets, ws, { type: "activate", tab: "t2" });
    await flush();
    expect(h.activated).toEqual(["t2"]);
    expect(ws.texts().find((m) => m.type === "dialog")).toEqual({ type: "dialog", tab: "t2", kind: "alert", message: "hello" });
    h.emit({ type: "console", tab: "t1", entry: { id: 99 } });
    expect(ws.texts().some((m) => m.type === "console" && m.entry.id === 99)).toBe(false);
  });

  test("each backlog follows logsCleared, on pane on and on tab switch", async () => {
    const { sockets } = setup();
    const ws = connect(sockets);
    await flush();
    const logged = () => ws.texts().filter((m) => ["logsCleared", "console", "network"].includes(m.type)).map((m) => `${m.type}:${m.kind ?? m.entry.id}`);
    send(sockets, ws, { type: "panes", console: true, network: true });
    const full = ["logsCleared:console", "console:1", "console:2", "logsCleared:network", "network:7"];
    expect(logged()).toEqual(full);
    send(sockets, ws, { type: "activate", tab: "t2" });
    await flush();
    send(sockets, ws, { type: "activate", tab: "t1" });
    await flush();
    expect(logged()).toEqual([...full, "logsCleared:console", "logsCleared:network", ...full]);
  });

  test("logsCleared needs the tab and its pane, preserve only the tab", async () => {
    const { h, sockets } = setup();
    h.kept.on = true;
    const a = connect(sockets);
    const b = connect(sockets);
    await flush();
    expect(a.texts().at(-1)).toEqual({ type: "preserve", tab: "t1", on: true });
    send(sockets, a, { type: "panes", console: true });
    const base = [a, b].map((ws) => ws.texts().length);
    h.emit({ type: "logsCleared", tab: "t1", kind: "console" });
    h.emit({ type: "logsCleared", tab: "t1", kind: "network" });
    h.emit({ type: "logsCleared", tab: "t2", kind: "console" });
    h.emit({ type: "preserve", tab: "t1", on: false });
    h.emit({ type: "preserve", tab: "t2", on: true });
    expect(a.texts().slice(base[0])).toEqual([
      { type: "logsCleared", tab: "t1", kind: "console" },
      { type: "preserve", tab: "t1", on: false },
    ]);
    expect(b.texts().slice(base[1])).toEqual([{ type: "preserve", tab: "t1", on: false }]);
  });

  test("other events are forwarded to every viewer", async () => {
    const { h, sockets } = setup();
    const a = connect(sockets);
    const b = connect(sockets);
    await flush();
    const base = [a, b].map((ws) => ws.texts().length);
    h.emit({ type: "clipboard", text: "copied" });
    h.emit({ type: "paused", tab: "t1", paused: true });
    [a, b].forEach((ws, i) => expect(ws.texts().slice(base[i]).map((m) => m.type)).toEqual(["clipboard", "paused"]));
  });

  test("a bad message is ignored and a failing one answers with an error message", async () => {
    const { sockets } = setup();
    const ws = connect(sockets);
    await flush();
    const n = ws.sent.length;
    sockets.handler.message(ws, "nope");
    send(sockets, ws, { type: "viewport", w: -1, h: 1, dpr: 1 });
    send(sockets, ws, { type: "selectChoice", id: "zz", value: "a" });
    await flush();
    expect(ws.texts().at(-1)).toEqual({ type: "error", message: "Unknown select" });
    expect(ws.sent.length).toBe(n + 1);
  });

  test("dialogAnswer reaches the service", async () => {
    const { h, sockets } = setup();
    const ws = connect(sockets);
    await flush();
    send(sockets, ws, { type: "dialogAnswer", tab: "t1", accept: true, text: "x" });
    await flush();
    expect(h.answers).toEqual([["t1", true, "x"]]);
  });
});

describe("input", () => {
  test("a left click goes to the active tab as press and release and triggers the clipboard sync", async () => {
    const { h, sockets } = setup();
    const ws = connect(sockets);
    await flush();
    send(sockets, ws, { type: "input", event: { type: "mouse", action: "down", x: 5, y: 6, button: "left" } });
    send(sockets, ws, { type: "input", event: { type: "mouse", action: "up", x: 5, y: 6, button: "left" } });
    await flush();
    const calls = h.sessions.get("t1")!.calls.filter((c) => c.method === "Input.dispatchMouseEvent");
    expect(calls.map((c) => c.params.type)).toEqual(["mousePressed", "mouseReleased"]);
    expect(h.clipboard()).toBe(1);
  });

  test("a key press maps with its text and modifiers", async () => {
    const { h, sockets } = setup();
    const ws = connect(sockets);
    await flush();
    send(sockets, ws, { type: "input", event: { type: "key", action: "down", key: "a", code: "KeyA", modifiers: { shift: true } } });
    await flush();
    const c = h.sessions.get("t1")!.calls.find((x) => x.method === "Input.dispatchKeyEvent")!;
    expect(c.params).toMatchObject({ type: "keyDown", key: "a", text: "a", modifiers: 8, windowsVirtualKeyCode: 65 });
    expect(h.clipboard()).toBe(0);
  });

  test("a right click the page did not handle sends a contextmenu to that viewer", async () => {
    const { h, sockets } = setup();
    const ws = connect(sockets);
    const other = connect(sockets);
    await flush();
    h.sessions.get("t1")!.results["Runtime.evaluate"] = { result: { value: true } };
    send(sockets, ws, { type: "input", event: { type: "mouse", action: "down", x: 1, y: 2, button: "right" } });
    send(sockets, ws, { type: "input", event: { type: "mouse", action: "up", x: 1, y: 2, button: "right" } });
    await flush();
    expect(ws.texts().find((m) => m.type === "contextmenu")).toMatchObject({ tab: "t1", x: 1, y: 2 });
    expect(other.texts().some((m) => m.type === "contextmenu")).toBe(false);
  });

  test("a left release on a select sends its options and the choice is applied", async () => {
    const { h, sockets } = setup();
    const ws = connect(sockets);
    await flush();
    const s = h.sessions.get("t1")!;
    s.results["DOM.getNodeForLocation"] = { backendNodeId: 1 };
    s.results["DOM.resolveNode"] = { object: { objectId: "o1" } };
    s.results["Runtime.callFunctionOn"] = { result: { objectId: "sel1", value: [{ value: "a", label: "A", selected: true, disabled: false }] } };
    send(sockets, ws, { type: "input", event: { type: "mouse", action: "up", x: 3, y: 4, button: "left" } });
    await wait(10);
    expect(ws.texts().find((m) => m.type === "select")).toMatchObject({ tab: "t1", id: "s1", options: [{ value: "a" }] });
    send(sockets, ws, { type: "selectChoice", id: "s1", value: "a" });
    await wait(10);
    const call = s.calls.filter((c) => c.method === "Runtime.callFunctionOn").at(-1)!;
    expect(call.params).toMatchObject({ objectId: "sel1", arguments: [{ value: "a" }] });
  });
});

describe("screencast", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 1, 2, 3]).toString("base64");
  const frame = (s: FakeSession) => s.emit("Page.screencastFrame", { data: jpeg, sessionId: 1, metadata: { offsetTop: 0, pageScaleFactor: 1, deviceWidth: 800, deviceHeight: 600, scrollOffsetX: 0, scrollOffsetY: 0 } });

  test("no cast until a visible viewer reports a viewport, and none after it leaves", async () => {
    const { h, sockets } = setup();
    const ws = connect(sockets);
    await flush();
    const s = h.sessions.get("t1")!;
    send(sockets, ws, { type: "visible", visible: true });
    expect(s.calls.some((c) => c.method === "Page.startScreencast")).toBe(false);
    send(sockets, ws, { type: "viewport", w: 800, h: 600, dpr: 2 });
    await flush();
    const start = s.calls.find((c) => c.method === "Page.startScreencast")!;
    expect(start.params).toMatchObject({ format: "jpeg", quality: 80, maxWidth: 1600, maxHeight: 1200 });
    expect(s.calls.find((c) => c.method === "Emulation.setDeviceMetricsOverride")!.params).toMatchObject({ width: 800, height: 600, deviceScaleFactor: 2 });
    sockets.handler.close(ws);
    await flush();
    expect(s.calls.some((c) => c.method === "Page.stopScreencast")).toBe(true);
  });

  test("frames arrive as binary messages with a rising sequence number", async () => {
    const { h, sockets } = setup();
    const ws = connect(sockets);
    await flush();
    send(sockets, ws, { type: "visible", visible: true });
    send(sockets, ws, { type: "viewport", w: 100, h: 100, dpr: 1 });
    await flush();
    const s = h.sessions.get("t1")!;
    frame(s);
    frame(s);
    const frames = ws.sent.filter((d): d is Uint8Array => typeof d !== "string").map((d) => decodeFrame(d)!);
    expect(frames.map((f) => f.seq)).toEqual([1, 2]);
    expect([...frames[0]!.jpeg]).toEqual([0xff, 0xd8, 1, 2, 3]);
    expect(s.calls.filter((c) => c.method === "Page.screencastFrameAck").length).toBe(2);
  });

  test("two viewers of the tab share one cast; the quality drops under a high buffer and recovers", async () => {
    const { h, sockets } = setup();
    const a = connect(sockets);
    const b = connect(sockets);
    await flush();
    for (const ws of [a, b]) {
      send(sockets, ws, { type: "visible", visible: true });
      send(sockets, ws, { type: "viewport", w: 100, h: 100, dpr: 1 });
    }
    await flush();
    const s = h.sessions.get("t1")!;
    expect(s.calls.filter((c) => c.method === "Page.startScreencast").length).toBe(1);
    const startsBefore = s.calls.filter((c) => c.method === "Page.startScreencast").length;
    a.buffered = 300 * 1024;
    frame(s);
    const qualities = () => s.calls.filter((c) => c.method === "Page.startScreencast").map((c) => c.params.quality);
    expect(qualities().length).toBe(startsBefore + 1);
    expect(qualities().at(-1)).toBe(70);
    expect(a.sent.some((d) => typeof d !== "string")).toBe(false);
    expect(b.sent.some((d) => typeof d !== "string")).toBe(true);
    a.buffered = 0;
    frame(s);
    expect(qualities().at(-1)).toBe(80);
    expect(a.sent.some((d) => typeof d !== "string")).toBe(true);
  });

  test("a viewport change restarts the cast and an emulated size wins", async () => {
    const { h, sockets } = setup();
    const ws = connect(sockets);
    await flush();
    send(sockets, ws, { type: "visible", visible: true });
    send(sockets, ws, { type: "viewport", w: 100, h: 100, dpr: 1 });
    await flush();
    const s = h.sessions.get("t1")!;
    send(sockets, ws, { type: "viewport", w: 200, h: 150, dpr: 1 });
    expect(s.calls.filter((c) => c.method === "Page.stopScreencast").length).toBe(1);
    expect(s.calls.filter((c) => c.method === "Page.startScreencast").at(-1)!.params).toMatchObject({ maxWidth: 200, maxHeight: 150 });
    h.setEmu({ width: 375, height: 667, dpr: 2, mobile: true });
    h.emit({ type: "emulation", tab: "t1", emulation: { width: 375 } });
    expect(s.calls.filter((c) => c.method === "Page.startScreencast").at(-1)!.params).toMatchObject({ maxWidth: 750, maxHeight: 1334 });
  });

  test("a tab change moves the cast to the new active tab", async () => {
    const { h, sockets } = setup();
    const ws = connect(sockets);
    await flush();
    send(sockets, ws, { type: "visible", visible: true });
    send(sockets, ws, { type: "viewport", w: 100, h: 100, dpr: 1 });
    await flush();
    send(sockets, ws, { type: "activate", tab: "t2" });
    await flush();
    expect(h.sessions.get("t1")!.calls.some((c) => c.method === "Page.stopScreencast")).toBe(true);
    expect(h.sessions.get("t2")!.calls.some((c) => c.method === "Page.startScreencast")).toBe(true);
  });
});

describe("DevTools relay", () => {
  const assets = () => {
    const urls: string[] = [];
    return {
      urls,
      fetch: async (url: string) => (urls.push(url), new Response("<html>", { status: 200, headers: { "content-type": "text/html" } })),
    };
  };

  test("the ticket url exchanges once for a cookie, then assets are proxied under the whitelist", async () => {
    const a = assets();
    const { sockets } = setup({ httpBase: () => "http://127.0.0.1:9222", fetch: a.fetch });
    const { ticket, url } = sockets.devtoolsTicket("t1");
    expect(url).toStartWith("/api/browser/devtools/devtools/inspector.html?ticket=");
    expect(url).toContain(ticket);
    const first = await sockets.http(new Request(`http://app.test${url}`, { headers: { host: "app.test" } }), new URL(`http://app.test${url}`));
    expect(first.status).toBe(302);
    const cookie = first.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Path=/api/browser/devtools/");
    const loc = first.headers.get("location")!;
    expect(loc).not.toContain("ticket=");
    expect(decodeURIComponent(loc)).toContain("ws=app.test/api/browser/devtools?t=");
    const again = await sockets.http(new Request(`http://app.test${url}`), new URL(`http://app.test${url}`));
    expect(again.status).toBe(401);

    const cookieHeader = cookie.split(";")[0]!;
    const asset = new URL("http://app.test/api/browser/devtools/devtools/inspector.html");
    expect((await sockets.http(new Request(asset), asset)).status).toBe(401);
    const ok = await sockets.http(new Request(asset, { headers: { cookie: cookieHeader } }), asset);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("<html>");
    expect(a.urls).toEqual(["http://127.0.0.1:9222/devtools/inspector.html"]);

    for (const bad of ["/api/browser/devtools/json/version", "/api/browser/devtools/devtools/../json"]) {
      const u = new URL(`http://app.test${bad}`);
      expect((await sockets.http(new Request(u, { headers: { cookie: cookieHeader } }), u)).status).toBe(404);
    }
    expect(a.urls.length).toBe(1);
  });

  test("pipe mode has no asset source", async () => {
    const { sockets } = setup({});
    const { url } = sockets.devtoolsTicket("t1");
    const res = await sockets.http(new Request(`http://app.test${url}`), new URL(`http://app.test${url}`));
    const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
    const asset = new URL("http://app.test/api/browser/devtools/devtools/inspector.html");
    const r = await sockets.http(new Request(asset, { headers: { cookie } }), asset);
    expect(r.status).toBe(503);
  });

  test("an unknown tab gets no ticket", () => {
    const { sockets } = setup();
    expect(() => sockets.devtoolsTicket("t9")).toThrow("Unknown tab.");
  });

  test("the relay attaches one flattened session, forwards commands with the session id and events back", async () => {
    const { h, sockets } = setup();
    const { url } = sockets.devtoolsTicket("t1");
    const wsTicket = decodeURIComponent(new URL(`http://x${url}`).searchParams.get("ws")!).split("t=")[1]!;
    const bound: unknown[] = [];
    const up = sockets.upgrades()["/api/browser/devtools"]!;
    expect(up(new Request(`http://x/api/browser/devtools?t=${wsTicket}`), { upgrade: (_r: Request, o: unknown) => (bound.push(o), true) })).toBeUndefined();
    const data = (bound[0] as { data: unknown }).data;
    expect(data).toEqual({ kind: "devtools", tab: "t1" });
    const ws = fakeWs(data);
    sockets.handler.open(ws);
    await flush();
    expect(h.client.calls[0]).toMatchObject({ method: "Target.attachToTarget", params: { targetId: "target-t1", flatten: true } });

    h.client.handlers["DOM.getDocument"] = () => ({ root: { nodeId: 1 } });
    sockets.handler.message(ws, JSON.stringify({ id: 42, method: "DOM.getDocument", params: { depth: 1 } }));
    await flush();
    expect(h.client.calls.find((c) => c.method === "DOM.getDocument")).toMatchObject({ sessionId: "S1", params: { depth: 1 } });
    expect(ws.texts()).toEqual([{ id: 42, result: { root: { nodeId: 1 } } }]);

    h.client.emit("DOM.documentUpdated", {}, "S1");
    h.client.emit("DOM.documentUpdated", {}, "OTHER");
    expect(ws.texts().filter((m) => m.method === "DOM.documentUpdated").length).toBe(1);

    h.client.handlers["Bad.method"] = () => {
      throw Object.assign(new Error("nope"), { code: -32601 });
    };
    sockets.handler.message(ws, JSON.stringify({ id: 43, method: "Bad.method" }));
    await flush();
    expect(ws.texts().at(-1)).toEqual({ id: 43, error: { code: -32601, message: "nope" } });

    sockets.handler.close(ws);
    expect(h.client.calls.at(-1)).toMatchObject({ method: "Target.detachFromTarget", params: { sessionId: "S1" } });
    h.client.emit("DOM.documentUpdated", {}, "S1");
    expect(ws.texts().filter((m) => m.method === "DOM.documentUpdated").length).toBe(1);
  });

  test("server messages the relay sends are not stream messages", () => {
    expect(parseServerMsg('{"id":1,"result":{}}')).toBeNull();
  });
});
