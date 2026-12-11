import { describe, expect, test } from "bun:test";
import { coreTopics, topic } from "@kedalion/contract";
import { appTopics, createAppBus } from "../server/bus";

const demo = topic("demo", undefined as never);
const param = topic("things", undefined as never, { param: true });

describe("app bus", () => {
  test("appTopics adds the missing core topics once", () => {
    const names = appTopics([demo, ...coreTopics.slice(0, 2)]).map((t) => t.name);
    expect(names.filter((n) => n === "toast")).toHaveLength(1);
    for (const t of coreTopics) expect(names).toContain(t.name);
    expect(names).toContain("demo");
  });

  test("publish reaches page connections and server listeners", () => {
    const bus = createAppBus({ topics: appTopics([demo]) });
    const frames: string[] = [];
    const conn = bus.connect((f) => frames.push(f));
    conn.message(JSON.stringify({ op: "sub", topic: "demo" }));
    const heard: unknown[] = [];
    bus.on("demo", (d) => heard.push(d));
    bus.publish("demo", { n: 1 });
    expect(frames.map((f) => JSON.parse(f))).toEqual([{ topic: "demo", data: { n: 1 } }]);
    expect(heard).toEqual([{ n: 1 }]);
  });

  test("subscriberCount counts pages only", () => {
    const bus = createAppBus({ topics: appTopics([demo]) });
    bus.on("demo", () => {});
    expect(bus.subscriberCount("demo")).toBe(0);
    const conn = bus.connect(() => {});
    conn.message(JSON.stringify({ op: "sub", topic: "demo" }));
    expect(bus.subscriberCount("demo")).toBe(1);
    conn.close();
    expect(bus.subscriberCount("demo")).toBe(0);
  });

  test("an unsubscribed listener hears nothing and a failing one does not stop the others", () => {
    const errors: string[] = [];
    const bus = createAppBus({ topics: appTopics([demo]), log: { error: (m) => errors.push(m) } });
    const a: unknown[] = [];
    const off = bus.on("demo", (d) => a.push(d));
    bus.on("demo", () => {
      throw new Error("boom");
    });
    const c: unknown[] = [];
    bus.on("demo", (d) => c.push(d));
    bus.publish("demo", 1);
    off();
    bus.publish("demo", 2);
    expect(a).toEqual([1]);
    expect(c).toEqual([1, 2]);
    expect(errors.some((e) => e.includes("boom"))).toBe(true);
  });

  test("initial values and the watch hook follow the subscription", () => {
    const watched: [string, number][] = [];
    const bus = createAppBus({
      topics: appTopics([param]),
      initial: { things: (id) => ({ id }), toast: () => [] },
      watch: (name, count) => void watched.push([name, count]),
    });
    const frames: string[] = [];
    const conn = bus.connect((f) => frames.push(f));
    conn.message(JSON.stringify({ op: "sub", topic: "things.a" }));
    conn.message(JSON.stringify({ op: "sub", topic: "toast" }));
    expect(frames.map((f) => JSON.parse(f))).toEqual([
      { topic: "things.a", data: { id: "a" } },
      { topic: "toast", data: [] },
    ]);
    expect(watched).toEqual([
      ["things.a", 1],
      ["toast", 1],
    ]);
    conn.close();
    expect(watched.slice(2)).toEqual([
      ["things.a", 0],
      ["toast", 0],
    ]);
  });
});
