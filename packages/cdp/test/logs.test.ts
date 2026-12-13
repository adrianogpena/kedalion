import { expect, test } from "bun:test";
import { createFakeClient } from "../src/fake";
import { createConsoleLog, createNetworkLog, FRAME_CAP, FRAME_PAYLOAD_LIMIT, RECORD_BODY_LIMIT, RECORD_MAX_ENCODED } from "../src/logs";

const setup = () => {
  const client = createFakeClient();
  return { client, session: client.session("s") };
};
const emit = (c: ReturnType<typeof createFakeClient>, ev: string, p: any) => c.emit(ev, p, "s");
const tick = () => new Promise((r) => setTimeout(r, 0));

test("console ring keeps only the newest entries", () => {
  const { client, session } = setup();
  const log = createConsoleLog(session, { cap: 3 });
  for (let i = 0; i < 5; i++) emit(client, "Runtime.consoleAPICalled", { type: "log", args: [{ value: `m${i}` }] });
  expect(log.entries().map((e) => e.text)).toEqual(["m2", "m3", "m4"]);
  expect(log.entries({ since: 4 }).map((e) => e.text)).toEqual(["m4"]);
  expect(log.entries({ limit: 1 }).map((e) => e.text)).toEqual(["m4"]);
  expect(log.entries().map((e) => e.id)).toEqual([3, 4, 5]);
});

test("console default cap is 2000", () => {
  const { client, session } = setup();
  const log = createConsoleLog(session);
  for (let i = 0; i < 2005; i++) emit(client, "Runtime.consoleAPICalled", { type: "log", args: [{ value: "x" }] });
  expect(log.entries()).toHaveLength(2000);
  expect(log.entries()[0]!.id).toBe(6);
});

test("console maps api calls, exceptions and log entries", () => {
  const { client, session } = setup();
  const log = createConsoleLog(session);
  const seen: string[] = [];
  log.on("entry", (e) => seen.push(e.text));
  emit(client, "Runtime.consoleAPICalled", {
    type: "warning",
    args: [{ value: "a" }, { type: "object", description: "Object" }],
    stackTrace: { callFrames: [{ url: "http://x/app.js", lineNumber: 9 }] },
  });
  emit(client, "Runtime.exceptionThrown", {
    exceptionDetails: { text: "Uncaught", exception: { description: "Error: boom" }, stackTrace: { callFrames: [{ functionName: "f", url: "u", lineNumber: 0, columnNumber: 0 }] } },
  });
  emit(client, "Log.entryAdded", { entry: { level: "error", text: "net fail", url: "http://x/y", lineNumber: 0 } });
  const [a, b, c] = log.entries();
  expect(a).toMatchObject({ level: "warn", text: "a Object", args: ["a", "Object"], source: { url: "http://x/app.js", line: 10 } });
  expect(b).toMatchObject({ level: "error", text: "Error: boom", stack: "at f (u:1:1)" });
  expect(c).toMatchObject({ level: "error", text: "net fail" });
  expect(seen).toHaveLength(3);
  expect(log.entries({ filter: { level: "warn" } })).toHaveLength(1);
  expect(log.entries({ filter: { text: "BOOM" } })).toHaveLength(1);
});

test("console levels: assert is error, verbose is debug", () => {
  const { client, session } = setup();
  const log = createConsoleLog(session);
  emit(client, "Runtime.consoleAPICalled", { type: "assert", args: [{ value: "a" }] });
  emit(client, "Log.entryAdded", { entry: { level: "verbose", text: "v" } });
  emit(client, "Log.entryAdded", { entry: { level: "warning", text: "w" } });
  expect(log.entries().map((e) => e.level)).toEqual(["error", "debug", "warn"]);
});

test("console entries from a child target carry the frame label", () => {
  const { client, session } = setup();
  const log = createConsoleLog(session);
  const label = "iframe http://x/frame";
  const child = createConsoleLog({ send: session.send, on: (ev, cb) => session.on(ev, (p) => cb(p, label)) });
  emit(client, "Runtime.consoleAPICalled", { type: "log", args: [{ value: "x" }] });
  expect(child.entries()[0]!.frame).toBe(label);
  expect(log.entries()[0]!.frame).toBeUndefined();
});

test("console clears on main-frame navigation unless preserve is set", () => {
  const { client, session } = setup();
  const log = createConsoleLog(session);
  emit(client, "Runtime.consoleAPICalled", { type: "log", args: [{ value: "x" }] });
  emit(client, "Page.frameNavigated", { frame: { parentId: "p" } });
  expect(log.entries()).toHaveLength(1);
  emit(client, "Page.frameNavigated", { frame: {} });
  expect(log.entries()).toHaveLength(0);
  log.preserve = true;
  emit(client, "Runtime.consoleAPICalled", { type: "log", args: [{ value: "y" }] });
  emit(client, "Page.frameNavigated", { frame: {} });
  expect(log.entries()).toHaveLength(1);
});

test("console byteSize grows with entries and dispose stops capture", () => {
  const { client, session } = setup();
  const log = createConsoleLog(session);
  expect(log.byteSize()).toBe(0);
  emit(client, "Runtime.consoleAPICalled", { type: "log", args: [{ value: "hello" }] });
  const one = log.byteSize();
  expect(one).toBeGreaterThan(0);
  log.dispose();
  emit(client, "Runtime.consoleAPICalled", { type: "log", args: [{ value: "hello" }] });
  expect(log.byteSize()).toBe(one);
});

test("network request lifecycle merges into one entry", () => {
  const { client, session } = setup();
  const log = createNetworkLog(session);
  emit(client, "Network.requestWillBeSent", { requestId: "r1", timestamp: 10, type: "XHR", request: { url: "http://x/api", method: "POST", headers: { a: "1" }, hasPostData: true } });
  emit(client, "Network.responseReceived", { requestId: "r1", type: "XHR", response: { status: 201, mimeType: "application/json", headers: { b: "2" } } });
  emit(client, "Network.dataReceived", { requestId: "r1", dataLength: 40 });
  emit(client, "Network.loadingFinished", { requestId: "r1", timestamp: 10.25, encodedDataLength: 55 });
  expect(log.entries()).toMatchObject([{ id: 1, requestId: "r1", method: "POST", url: "http://x/api", type: "xhr", status: 201, mime: "application/json", size: 55, timing: 250, done: true }]);
});

test("failed requests carry the reason", () => {
  const { client, session } = setup();
  const log = createNetworkLog(session);
  emit(client, "Network.requestWillBeSent", { requestId: "r1", timestamp: 1, request: { url: "http://x/", method: "GET" } });
  emit(client, "Network.loadingFailed", { requestId: "r1", timestamp: 2, errorText: "net::ERR_CONNECTION_REFUSED" });
  expect(log.entries()[0]).toMatchObject({ failed: "net::ERR_CONNECTION_REFUSED", done: true, timing: 1000 });
  expect(log.entries({ filter: { failed: true } })).toHaveLength(1);
  expect(log.entries({ filter: { failed: false } })).toHaveLength(0);
});

test("failed filter includes 4xx/5xx and type filter ignores case", () => {
  const { client, session } = setup();
  const log = createNetworkLog(session);
  emit(client, "Network.requestWillBeSent", { requestId: "r1", timestamp: 1, type: "XHR", request: { url: "http://x/a", method: "POST" } });
  emit(client, "Network.responseReceived", { requestId: "r1", type: "XHR", response: { status: 500, headers: {} } });
  emit(client, "Network.loadingFinished", { requestId: "r1", timestamp: 2, encodedDataLength: 5 });
  expect(log.entries({ filter: { failed: true } })).toHaveLength(1);
  expect(log.entries({ filter: { failed: false } })).toHaveLength(0);
  expect(log.entries({ filter: { type: "XHR" } })).toHaveLength(1);
  expect(log.entries({ filter: { type: "xhr" } })).toHaveLength(1);
});

test("a canceled request after a response is not failed", () => {
  const { client, session } = setup();
  const log = createNetworkLog(session);
  emit(client, "Network.requestWillBeSent", { requestId: "r1", timestamp: 1, type: "Media", request: { url: "http://x/v.mp4", method: "GET" } });
  emit(client, "Network.responseReceived", { requestId: "r1", type: "Media", response: { status: 206, headers: {} } });
  emit(client, "Network.loadingFailed", { requestId: "r1", timestamp: 2, canceled: true });
  expect(log.entries()[0]).toMatchObject({ failed: "canceled", status: 206 });
  expect(log.entries({ filter: { failed: true } })).toHaveLength(0);
});

test("redirects finish the first entry and start another", () => {
  const { client, session } = setup();
  const log = createNetworkLog(session);
  emit(client, "Network.requestWillBeSent", { requestId: "r1", timestamp: 1, request: { url: "http://x/a", method: "GET" } });
  emit(client, "Network.requestWillBeSent", { requestId: "r1", timestamp: 1.1, request: { url: "http://x/b", method: "GET" }, redirectResponse: { status: 302 } });
  const [a, b] = log.entries();
  expect(a).toMatchObject({ status: 302, done: true });
  expect(b).toMatchObject({ url: "http://x/b", done: false });
});

test("network ring cap evicts the oldest", () => {
  const { client, session } = setup();
  const log = createNetworkLog(session, { cap: 2 });
  for (let i = 0; i < 4; i++) emit(client, "Network.requestWillBeSent", { requestId: `r${i}`, timestamp: i, request: { url: `http://x/${i}`, method: "GET" } });
  expect(log.entries().map((e) => e.url)).toEqual(["http://x/2", "http://x/3"]);
  expect(log.entries().map((e) => e.id)).toEqual([3, 4]);
});

test("network log clears on navigation but keeps the document request, or everything with preserve", () => {
  const { client, session } = setup();
  const log = createNetworkLog(session);
  emit(client, "Network.requestWillBeSent", { requestId: "old", timestamp: 1, request: { url: "http://x/old", method: "GET" } });
  emit(client, "Network.requestWillBeSent", { requestId: "L1", timestamp: 2, request: { url: "http://x/doc", method: "GET" } });
  emit(client, "Page.frameNavigated", { frame: { loaderId: "L1" } });
  expect(log.entries().map((e) => e.url)).toEqual(["http://x/doc"]);
  log.preserve = true;
  emit(client, "Page.frameNavigated", { frame: { loaderId: "L2" } });
  expect(log.entries()).toHaveLength(1);
});

test("logs tell their clears and preserve changes; the kept document entry follows the clear", () => {
  const { client, session } = setup();
  const log = createNetworkLog(session);
  const seen: string[] = [];
  log.on("entry", (e) => seen.push(e.requestId));
  log.on("clear", () => seen.push("clear"));
  log.on("preserve", (on) => seen.push(`preserve ${on}`));
  emit(client, "Network.requestWillBeSent", { requestId: "L1", timestamp: 1, request: { url: "http://x/doc", method: "GET" } });
  emit(client, "Page.frameNavigated", { frame: { loaderId: "L1" } });
  log.preserve = true;
  log.preserve = true;
  emit(client, "Page.frameNavigated", { frame: { loaderId: "L2" } });
  log.clear();
  expect(seen).toEqual(["L1", "clear", "L1", "preserve true", "clear"]);
});

test("detail fetches post data and the body, flagging base64", async () => {
  const { client, session } = setup();
  client.handlers["Network.getRequestPostData"] = () => ({ postData: "a=1" });
  client.handlers["Network.getResponseBody"] = () => ({ body: "AAEC", base64Encoded: true });
  const log = createNetworkLog(session);
  emit(client, "Network.requestWillBeSent", { requestId: "r1", timestamp: 1, request: { url: "http://x/", method: "POST", headers: { h: "v" }, hasPostData: true } });
  emit(client, "Network.loadingFinished", { requestId: "r1", timestamp: 2, encodedDataLength: 3 });
  expect(await log.detail(1)).toEqual({ requestHeaders: { h: "v" }, responseHeaders: {}, postData: "a=1", body: "AAEC", base64: true, bodyBytes: 3 });
  expect(await log.detail(99)).toBeUndefined();
});

test("detail truncates text bodies over 1 MB, full returns all", async () => {
  const { client, session } = setup();
  client.handlers["Network.getResponseBody"] = () => ({ body: "a".repeat(1024 * 1024 + 5), base64Encoded: false });
  const log = createNetworkLog(session);
  emit(client, "Network.requestWillBeSent", { requestId: "r1", timestamp: 1, request: { url: "http://x/", method: "GET" } });
  emit(client, "Network.loadingFinished", { requestId: "r1", timestamp: 2 });
  const d = await log.detail(1);
  expect(d!.truncated).toBe(true);
  expect(d!.body).toHaveLength(1024 * 1024);
  expect((await log.detail(1, { full: true }))!.body).toHaveLength(1024 * 1024 + 5);
});

test("network records websocket frames, cache hits and extra info", async () => {
  const { client, session } = setup();
  const net = createNetworkLog(session);
  emit(client, "Network.webSocketCreated", { requestId: "w", url: "ws://x/s" });
  emit(client, "Network.webSocketFrameSent", { requestId: "w", timestamp: 1, response: { opcode: 1, payloadData: "hi" } });
  emit(client, "Network.webSocketFrameReceived", { requestId: "w", timestamp: 2, response: { opcode: 1, payloadData: "yo" } });
  const ws = net.entries()[0]!;
  expect((await net.detail(ws.id))?.frames?.map((f) => `${f.dir}:${f.payload}`)).toEqual(["sent:hi", "recv:yo"]);
  emit(client, "Network.webSocketClosed", { requestId: "w", timestamp: 3 });
  expect(net.entries()[0]!.done).toBe(true);

  emit(client, "Network.responseReceivedExtraInfo", { requestId: "r", headers: { "set-cookie": "a=1" }, blockedCookies: [{ blockedReasons: ["SameSiteLax"], cookie: { name: "a" } }] });
  emit(client, "Network.requestWillBeSent", { requestId: "r", timestamp: 1, request: { method: "GET", url: "http://x/a", headers: { A: "1" } } });
  emit(client, "Network.requestServedFromCache", { requestId: "r" });
  const d = await net.detail(net.entries()[1]!.id);
  expect(net.entries()[1]!.fromCache).toBe(true);
  expect(d?.responseHeaders["set-cookie"]).toBe("a=1");
  expect(d?.blockedCookies).toEqual(["response cookie a: SameSiteLax"]);
});

test("frames: 200 per request, payload cut at 4096, EventSource events use the event name as opcode", async () => {
  const { client, session } = setup();
  const net = createNetworkLog(session);
  emit(client, "Network.requestWillBeSent", { requestId: "e", timestamp: 1, type: "EventSource", request: { url: "http://x/sse", method: "GET" } });
  for (let i = 0; i < FRAME_CAP + 5; i++) emit(client, "Network.eventSourceMessageReceived", { requestId: "e", timestamp: i, eventName: i === 0 ? "" : "tick", data: String(i) });
  emit(client, "Network.eventSourceMessageReceived", { requestId: "e", timestamp: 999, eventName: "big", data: "z".repeat(FRAME_PAYLOAD_LIMIT + 100) });
  const d = (await net.detail(1))!;
  expect(d.frames).toHaveLength(FRAME_CAP);
  const last = d.frames!.at(-1)!;
  expect(last.opcode).toBe("big");
  expect(last.payload).toHaveLength(FRAME_PAYLOAD_LIMIT);
  expect(d.frames![0]!.opcode).toBe("tick");
});

test("responses are recorded at finish, with the skip rules", async () => {
  const { client, session } = setup();
  const bodies: Record<string, any> = {
    text: { body: "hello", base64Encoded: false },
    big: { body: "a".repeat(RECORD_BODY_LIMIT + 10), base64Encoded: false },
    bin: { body: "AAEC", base64Encoded: true },
    img: { body: "img", base64Encoded: false },
    font: { body: "f", base64Encoded: false },
    media: { body: "m", base64Encoded: false },
    huge: { body: "h", base64Encoded: false },
  };
  client.handlers["Network.getResponseBody"] = (p) => bodies[p.requestId];
  const net = createNetworkLog(session);
  const types: Record<string, string> = { img: "Image", font: "Font", media: "Media" };
  for (const id of Object.keys(bodies)) {
    const request = { url: `http://x/${id}`, method: "GET", ...(id === "text" ? { postData: "q=1" } : {}) };
    emit(client, "Network.requestWillBeSent", { requestId: id, timestamp: 1, ...(types[id] ? { type: types[id] } : {}), request });
    emit(client, "Network.loadingFinished", { requestId: id, timestamp: 2, encodedDataLength: id === "huge" ? RECORD_MAX_ENCODED + 1 : 5 });
  }
  await tick();
  const rec = (name: string) => net.recorded(net.entries().find((e) => e.requestId === name)!.id);
  expect(rec("text")).toEqual({ postData: "q=1", body: "hello" });
  expect(rec("big")!.body).toHaveLength(RECORD_BODY_LIMIT);
  for (const skipped of ["bin", "img", "font", "media", "huge"]) expect(rec(skipped)!.body).toBeUndefined();
  expect(net.recorded(999)).toBeUndefined();
});

test("recorded bodies of child-target requests are skipped", async () => {
  const { client, session } = setup();
  client.handlers["Network.getResponseBody"] = () => ({ body: "c", base64Encoded: false });
  const label = "iframe http://x/f";
  const net = createNetworkLog({ send: session.send, on: (ev, cb) => session.on(ev, (p) => cb(p, label)) });
  emit(client, "Network.requestWillBeSent", { requestId: "c", timestamp: 1, request: { url: "http://x/c", method: "GET" } });
  emit(client, "Network.loadingFinished", { requestId: "c", timestamp: 2 });
  await tick();
  expect(net.entries()[0]!.frame).toBe(label);
  expect(net.recorded(1)!.body).toBeUndefined();
});

test("network byteSize counts headers, bodies and frames", async () => {
  const { client, session } = setup();
  client.handlers["Network.getResponseBody"] = () => ({ body: "a".repeat(1000), base64Encoded: false });
  const net = createNetworkLog(session);
  expect(net.byteSize()).toBe(0);
  emit(client, "Network.requestWillBeSent", { requestId: "r", timestamp: 1, request: { url: "http://x/", method: "GET", headers: { a: "b" } } });
  const before = net.byteSize();
  emit(client, "Network.loadingFinished", { requestId: "r", timestamp: 2 });
  await tick();
  expect(net.byteSize()).toBeGreaterThanOrEqual(before + 2000);
  net.clear();
  expect(net.byteSize()).toBe(0);
});
