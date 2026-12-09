import { expect, test } from "bun:test";
import { topic } from "@kedalion/contract";
import { z } from "../../contract/node_modules/zod";
import { createTopicBus, toastInitial } from "../src/topics";

const plain = topic("status", z.number());
const toast = topic("toast", z.any());
const trace = topic("agents.trace", z.any(), { param: true });

function setup(initial = {}) {
  const bus = createTopicBus({ topics: [plain, toast, trace], initial });
  const frames: unknown[] = [];
  const conn = bus.connect((f) => void frames.push(JSON.parse(f)));
  return { bus, conn, frames };
}

test("subscribe, publish and unsubscribe", () => {
  const { bus, conn, frames } = setup();
  conn.message('{"op":"sub","topic":"status"}');
  bus.publish("status", 1);
  conn.message('{"op":"unsub","topic":"status"}');
  bus.publish("status", 2);
  expect(frames).toEqual([{ topic: "status", data: 1 }]);
  expect(bus.subscriberCount("status")).toBe(0);
});

test("parametrised topics are subscribed per full name", () => {
  const { bus, conn, frames } = setup();
  conn.message('{"op":"sub","topic":"agents.trace.s1"}');
  bus.publish("agents.trace.s2", "other");
  bus.publish("agents.trace.s1", "mine");
  expect(frames).toEqual([{ topic: "agents.trace.s1", data: "mine" }]);
});

test("unknown topic, bare parametrised name and bad frames", () => {
  const { conn, frames } = setup();
  conn.message('{"op":"sub","topic":"nope"}');
  conn.message('{"op":"sub","topic":"agents.trace"}');
  conn.message("garbage");
  conn.message('{"op":"zap","topic":"status"}');
  expect(frames).toEqual([
    { topic: "nope", error: "unknownTopic" },
    { topic: "agents.trace", error: "unknownTopic" },
  ]);
});

test("close drops every subscription", () => {
  const { bus, conn } = setup();
  conn.message('{"op":"sub","topic":"status"}');
  conn.message('{"op":"sub","topic":"agents.trace.x"}');
  expect(conn.subscriptions().length).toBe(2);
  conn.close();
  expect(bus.subscriberCount("status")).toBe(0);
  expect(bus.subscriberCount("agents.trace.x")).toBe(0);
});

test("toast subscribe sends the current log first, capped at 200", () => {
  const log = Array.from({ length: 250 }, (_, i) => ({ id: String(i) }));
  const { bus, conn, frames } = setup({ toast: toastInitial(() => log) });
  conn.message('{"op":"sub","topic":"toast"}');
  bus.publish("toast", { id: "new" });
  expect((frames[0] as { data: unknown[] }).data.length).toBe(200);
  expect(frames[1]).toEqual({ topic: "toast", data: { id: "new" } });
});

test("a failing socket is dropped", () => {
  const bus = createTopicBus({ topics: [plain] });
  const conn = bus.connect(() => {
    throw new Error("closed");
  });
  conn.message('{"op":"sub","topic":"status"}');
  bus.publish("status", 1);
  expect(bus.subscriberCount("status")).toBe(0);
});

test("duplicate topic names are rejected", () => {
  expect(() => createTopicBus({ topics: [plain, plain] })).toThrow("Duplicate topic");
});
