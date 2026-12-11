import { expect, test } from "bun:test";
import { RateLimited } from "../src";
import { counting, flush, setup } from "./helpers";

test("one coalesced fetch per key; subscribers get the pushed data", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const key = s.host.register("demo", { n: 1 });
  const a: unknown[] = [];
  const b: unknown[] = [];
  s.host.subscribe(key, (d) => void a.push(d));
  s.host.subscribe(key, (d) => void b.push(d));
  await flush();
  expect(calls).toHaveLength(1);
  calls[0]!.resolve({ v: 1 });
  await flush();
  expect(a).toEqual([{ v: 1 }]);
  expect(b).toEqual([{ v: 1 }]);
  expect(s.published).toEqual([{ name: `collector.${key}`, data: { v: 1 } }]);
});

test("the last subscriber leaving aborts the in-flight fetch", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const key = s.host.register("demo");
  const u1 = s.host.subscribe(key, () => {});
  const u2 = s.host.subscribe(key, () => {});
  await flush();
  u1();
  expect(calls[0]!.signal.aborted).toBe(false);
  u2();
  expect(calls[0]!.signal.aborted).toBe(true);
  await flush();
  expect(s.published).toEqual([]);
  expect(s.pending()).toEqual([]);
});

test("page subscribers count like listeners", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const key = s.host.register("demo");
  s.host.setPages(key, 1);
  await flush();
  expect(calls).toHaveLength(1);
  s.host.setPages(key, 0);
  expect(calls[0]!.signal.aborted).toBe(true);
});

test("stale-while-revalidate: the cached value is delivered at once, then refetched when due", async () => {
  const s = setup();
  const first = counting();
  s.host.addSource(first.source);
  const key = s.host.register("demo");
  const off = s.host.subscribe(key, () => {});
  await flush();
  first.calls[0]!.resolve({ v: 1 });
  await flush();
  off();

  const s2 = setup();
  s2.m.db.run("insert into collector_cache (key, value, fetched_at) values (?, ?, ?)", [key, JSON.stringify({ v: 1 }), s2.now() - 120_000]);
  const second = counting();
  s2.host.addSource(second.source);
  expect(s2.host.register("demo")).toBe(key);
  expect(s2.host.initial(key)).toEqual({ v: 1 });
  const got: unknown[] = [];
  s2.host.subscribe(key, (d) => void got.push(d));
  expect(got).toEqual([{ v: 1 }]);
  await flush();
  expect(second.calls).toHaveLength(1);
  second.calls[0]!.resolve({ v: 2 });
  await flush();
  expect(got).toEqual([{ v: 1 }, { v: 2 }]);
});

test("fresh cache is not refetched until due", async () => {
  const s = setup();
  s.m.db.run("insert into collector_cache (key, value, fetched_at) values (?, ?, ?)", ["demo:-", JSON.stringify({ v: 1 }), s.now() - 10_000]);
  const { source, calls } = counting();
  s.host.addSource(source);
  const key = s.host.register("demo");
  s.host.subscribe(key, () => {});
  await flush();
  expect(calls).toHaveLength(0);
  expect(s.pending()).toEqual([50_000]);
  await s.advance(50_000);
  expect(calls).toHaveLength(1);
});

test("a source without ttl never sets a timer", async () => {
  const s = setup();
  const { source, calls } = counting({ ttl: undefined });
  s.host.addSource(source);
  const key = s.host.register("demo");
  s.host.subscribe(key, () => {});
  await flush();
  calls[0]!.resolve(1);
  await flush();
  expect(s.pending()).toEqual([]);
});

test("backoff doubles per failure up to max(15 min, ttl) and a success resets it", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const key = s.host.register("demo");
  s.host.subscribe(key, () => {});
  await flush();
  const delays: number[] = [];
  for (let i = 0; i < 6; i++) {
    calls[i]!.reject(new Error("down"));
    await flush();
    const [d] = s.pending();
    delays.push(d!);
    await s.advance(d!);
  }
  expect(delays).toEqual([120_000, 240_000, 480_000, 900_000, 900_000, 900_000]);
  calls[6]!.resolve({ ok: 1 });
  await flush();
  expect(s.pending()).toEqual([60_000]);
});

test("Retry-After waits at least that long", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const key = s.host.register("demo");
  s.host.subscribe(key, () => {});
  await flush();
  calls[0]!.reject(new RateLimited("limited", 600_000));
  await flush();
  expect(s.pending()).toEqual([600_000]);
});

test("unchanged data stretches the interval x1.5 up to x4; a change resets it", async () => {
  const s = setup();
  const { source, calls } = counting({ unchangedBackoff: true });
  s.host.addSource(source);
  const key = s.host.register("demo");
  s.host.subscribe(key, () => {});
  await flush();
  const delays: number[] = [];
  for (let i = 0; i < 5; i++) {
    calls[i]!.resolve({ same: true });
    await flush();
    const [d] = s.pending();
    delays.push(d!);
    await s.advance(d!);
  }
  expect(delays).toEqual([60_000, 90_000, 135_000, 202_500, 240_000]);
  calls[5]!.resolve({ same: false });
  await flush();
  expect(s.pending()).toEqual([60_000]);
});

test("nextRefreshMs raises the interval", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const key = s.host.register("demo");
  s.host.subscribe(key, () => {});
  await flush();
  calls[0]!.resolve({ nextRefreshMs: 300_000 });
  await flush();
  expect(s.pending()).toEqual([300_000]);
});

test("manual refresh resets the backoff and refetches", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const key = s.host.register("demo");
  s.host.subscribe(key, () => {});
  await flush();
  calls[0]!.reject(new Error("down"));
  await flush();
  expect(s.pending()).toEqual([120_000]);
  const p = s.host.refresh(key);
  await flush();
  expect(calls).toHaveLength(2);
  calls[1]!.resolve(1);
  await p;
  expect(s.pending()).toEqual([60_000]);
});

test("resume drops the backoff and refetches every subscribed source once, an unexpired Retry-After holds", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const k1 = s.host.register("demo", { n: 1 });
  const k2 = s.host.register("demo", { n: 2 });
  s.host.register("demo", { n: 3 });
  s.host.subscribe(k1, () => {});
  s.host.subscribe(k2, () => {});
  await flush();
  calls[0]!.reject(new Error("down"));
  calls[1]!.reject(new RateLimited("limited", 600_000));
  await flush();
  void s.host.resume();
  await flush();
  expect(calls).toHaveLength(3);
  expect(calls[2]!.config).toEqual({ n: 1 });
  expect(s.pending()).toContain(600_000);
});

test("requestRefresh refetches every subscribed key of the source", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const k1 = s.host.register("demo", { n: 1 });
  s.host.register("demo", { n: 2 });
  s.host.subscribe(k1, () => {});
  await flush();
  calls[0]!.resolve(1);
  await flush();
  void s.host.requestRefresh("demo");
  await flush();
  expect(calls).toHaveLength(2);
});

test("partial data is pushed on the topic but not cached", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const key = s.host.register("demo");
  s.host.subscribe(key, () => {});
  await flush();
  calls[0]!.partial({ part: 1 });
  expect(s.published).toEqual([{ name: `collector.${key}`, data: { part: 1 } }]);
  expect(s.host.initial(key)).toBeUndefined();
});

test("the aggregate delivers every registered config and starts no polling", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const k1 = s.host.register("demo", { n: 1 });
  const k2 = s.host.register("demo", { n: 2 });
  const seen: unknown[][] = [];
  s.host.subscribeAggregate("demo", (items) => void seen.push(items));
  await flush();
  expect(calls).toHaveLength(0);
  expect(seen).toEqual([[]]);
  s.host.subscribe(k1, () => {});
  s.host.subscribe(k2, () => {});
  await flush();
  calls[0]!.resolve("a");
  await flush();
  expect(seen.at(-1)).toEqual([{ key: k1, data: "a" }]);
});

test("an unknown source or key is notfound", () => {
  const s = setup();
  expect(() => s.host.register("nope")).toThrow("Unknown source");
  expect(() => s.host.subscribe("demo:-", () => {})).toThrow("Unknown collector key");
});
