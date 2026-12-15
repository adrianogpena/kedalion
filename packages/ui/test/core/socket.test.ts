import { afterAll, beforeAll, expect, test } from "bun:test";
import { connection, timing } from "../../src/core/internal";
import { connect, disconnect, onAsk, onTopic, pageId } from "../../src/core/socket";
import { FakeWebSocket, fakeFetch, installFakeWebSocket, json, restoreFetch, restoreWebSocket, stubBrowser, waitFor } from "./fakes";

let tickets = 0;
let failTickets = false;
const ticketTimes: number[] = [];

beforeAll(() => {
  stubBrowser("http://127.0.0.1:27610/#/agents");
  installFakeWebSocket();
  timing.backoffStartMs = 10;
  timing.backoffMaxMs = 40;
  timing.lostAfterMs = 30;
  fakeFetch((call) => {
    if (call.path !== "/api/socket.ticket") return json(404, { kind: "notfound", code: "routeNotFound", message: "x", detail: null, params: {} });
    ticketTimes.push(Date.now());
    if (failTickets) throw new TypeError("down");
    return json(200, { ticket: `t${++tickets}` });
  });
});

const realTiming = { ...timing };

afterAll(() => {
  disconnect();
  connection.set("stopped");
  Object.assign(timing, realTiming);
  restoreFetch();
  restoreWebSocket();
});

const last = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;

test("connect gets a ticket, says hello and subscribes", async () => {
  const seen: unknown[] = [];
  onTopic("status", (d) => seen.push(d));
  connect();
  connect();
  await waitFor(() => FakeWebSocket.instances.length === 1);
  expect(last().url).toBe("ws://127.0.0.1:27610/api/socket?t=t1");
  last().open();
  expect(connection.get()).toBe("open");
  expect(last().sent[0]).toEqual({ op: "hello", page: pageId });
  expect(last().sent).toContainEqual({ op: "sub", topic: "status" });
  last().message({ topic: "status", data: { n: 1 } });
  expect(seen).toEqual([{ n: 1 }]);
});

test("a second listener on a topic does not subscribe again; the last one unsubscribes", () => {
  const sock = last();
  const off1 = onTopic("toast", () => {});
  const off2 = onTopic("toast", () => {});
  expect(sock.sent.filter((m) => m.topic === "toast")).toEqual([{ op: "sub", topic: "toast" }]);
  off1();
  off2();
  expect(sock.sent.filter((m) => m.topic === "toast").pop()).toEqual({ op: "unsub", topic: "toast" });
});

test("after a drop it reconnects with a new ticket, hello and every subscription", async () => {
  last().drop();
  expect(connection.get()).toBe("connecting");
  await waitFor(() => FakeWebSocket.instances.length === 2);
  expect(last().url).toContain("t=t2");
  last().open();
  expect(connection.get()).toBe("open");
  expect(last().sent[0]).toEqual({ op: "hello", page: pageId });
  expect(last().sent).toContainEqual({ op: "sub", topic: "status" });
});

test("backoff doubles up to the maximum and the connection is lost after the limit", async () => {
  failTickets = true;
  ticketTimes.length = 0;
  last().drop();
  await waitFor(() => ticketTimes.length >= 5);
  const gaps = ticketTimes.slice(1).map((t, i) => t - ticketTimes[i]!);
  expect(gaps[1]!).toBeGreaterThanOrEqual(gaps[0]! + 5);
  expect(gaps[3]!).toBeLessThan(gaps[1]! + 20);
  await waitFor(() => connection.get() === "lost");
  failTickets = false;
  const before = FakeWebSocket.instances.length;
  await waitFor(() => FakeWebSocket.instances.length === before + 1);
  last().open();
  expect(connection.get()).toBe("open");
});

test("an ask is answered with a reply", async () => {
  onAsk("ui.save", async (body) => `saved ${String(body.id)}`);
  expect(last().sent.at(-1)).toEqual({ op: "sub", topic: "ui.save" });
  last().message({ topic: "ui.save", data: { id: "q1" } });
  await waitFor(() => last().sent.some((m) => m.op === "reply"));
  expect(last().sent.at(-1)).toEqual({ op: "reply", id: "q1", value: "saved q1" });
});

test("a draft ask without a handler is answered at once without a value", () => {
  last().message({ topic: "ui.dirty", data: { id: "q2" } });
  expect(last().sent.at(-1)).toEqual({ op: "reply", id: "q2" });
  const count = last().sent.length;
  last().message({ topic: "ui.flush", data: {} });
  last().message({ topic: "ui.other", data: { id: "q3" } });
  expect(last().sent.length).toBe(count);
});

test("a replaced socket stops without retrying, connect starts again", async () => {
  const count = FakeWebSocket.instances.length;
  last().drop(1000, "replaced");
  expect(connection.get()).toBe("stopped");
  await new Promise((r) => setTimeout(r, 60));
  expect(FakeWebSocket.instances.length).toBe(count);
  connect();
  expect(connection.get()).toBe("connecting");
  await waitFor(() => FakeWebSocket.instances.length === count + 1);
  last().open();
  expect(connection.get()).toBe("open");
});

test("ended stops all retries", async () => {
  const count = FakeWebSocket.instances.length;
  const sock = last();
  connection.set("ended");
  expect(sock.closed).toBe(true);
  sock.drop();
  await new Promise((r) => setTimeout(r, 80));
  expect(FakeWebSocket.instances.length).toBe(count);
  expect(connection.get()).toBe("ended");
});
