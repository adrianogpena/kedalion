import { beforeEach, expect, test } from "bun:test";
import {
  answer,
  createBaseline,
  createSubscribe,
  failureDelay,
  mapLimit,
  notifyChanges,
  parseTopic,
  resetNotifyChanges,
  setBaselineMode,
  sourceKey,
  unchangedInterval,
} from "../src";
import { counting, flush, setup } from "./helpers";

beforeEach(() => resetNotifyChanges());

test("sourceKey is the id and 16 hex chars of the sorted-key hash", () => {
  expect(sourceKey("pods")).toBe("pods:-");
  expect(sourceKey("pods", {})).toBe("pods:-");
  const a = sourceKey("fx", { b: 1, a: { y: 2, x: 1 } });
  expect(a).toMatch(/^fx:[0-9a-f]{16}$/);
  expect(sourceKey("fx", { a: { x: 1, y: 2 }, b: 1 })).toBe(a);
  expect(sourceKey("fx", { a: 1 })).not.toBe(a);
});

test("topic forms", () => {
  expect(parseTopic("pods:*")).toEqual({ kind: "aggregate", source: "pods" });
  expect(parseTopic("ticket-keys:-")).toEqual({ kind: "none", source: "ticket-keys" });
  expect(parseTopic("fx:0123456789abcdef")).toEqual({ kind: "hash", source: "fx", key: "fx:0123456789abcdef" });
  expect(parseTopic('fx:{"base":"USD"}')).toEqual({ kind: "json", source: "fx", config: { base: "USD" } });
  expect(() => parseTopic("fx")).toThrow();
  expect(() => parseTopic("fx:zz")).toThrow();
});

test("backoff arithmetic", () => {
  expect(unchangedInterval(60_000, 1)).toBe(90_000);
  expect(unchangedInterval(60_000, 9)).toBe(240_000);
  expect(failureDelay(60_000, 1, undefined)).toBe(120_000);
  expect(failureDelay(60_000, 20, undefined)).toBe(900_000);
  expect(failureDelay(60_000, 20, 3_600_000)).toBe(3_600_000);
  expect(failureDelay(60_000, 1, undefined, 500_000)).toBe(500_000);
});

test("ctx.subscribe through the host: json form registers, listener gets cache then pushes", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const subscribe = createSubscribe(s.host);
  const got: unknown[] = [];
  const off = subscribe('demo:{"n":1}', (d) => void got.push(d));
  await flush();
  calls[0]!.resolve("x");
  await flush();
  expect(got).toEqual(["x"]);
  const key = sourceKey("demo", { n: 1 });
  const again: unknown[] = [];
  subscribe(key, (d) => void again.push(d));
  expect(again).toEqual(["x"]);
  off();
  expect(() => subscribe("demo:0123456789abcdef", () => {})).toThrow("Unknown collector key");
});

test("baseline-pending: ask waits, restore compares, clean seeds, later polls are live", () => {
  const s = setup();
  const b = createBaseline(s.m.db, s.now);
  setBaselineMode("ask");
  expect(b.consume("k", { a: 1 })).toEqual({ phase: "wait" });
  expect(s.m.db.get("select 1 as x from runtime_state where key = 'collector.baseline.k'")).toBeUndefined();
  s.m.db.run("insert into runtime_state (key, value, updated_at) values ('collector.baseline.k', '{\"a\":0}', 1)");
  answer("restore");
  expect(b.consume("k", { a: 1 })).toEqual({ phase: "compare", previous: { a: 0 } });
  expect(b.consume("k", { a: 2 })).toEqual({ phase: "live" });
  expect(b.load("k")).toEqual({ a: 2 });
  setBaselineMode("clean");
  const fresh = createBaseline(s.m.db, s.now);
  expect(fresh.consume("k", { a: 3 })).toEqual({ phase: "seed" });
  expect(fresh.load("k")).toEqual({ a: 3 });
  expect(fresh.pending("other")).toBe(true);
});

const items = [
  { id: "a", s: "1" },
  { id: "b", s: "1" },
];
type Item = { id: string; s: string };
const opts = { key: (i: Item) => i.id, sig: (i: Item) => i.s, title: "PRs", line: (i: Item) => i.id };

test("notifyChanges: first call records, then new or changed items toast, grouped by heading", () => {
  const toasts: any[] = [];
  const notify = (t: any) => void toasts.push(t);
  notifyChanges(notify, "scope", items, opts);
  expect(toasts).toEqual([]);
  notifyChanges(notify, "scope", items, opts);
  expect(toasts).toEqual([]);
  notifyChanges(notify, "scope", [{ id: "a", s: "2" }, ...items.slice(1), { id: "c", s: "1" }], { ...opts, heading: (i: { id: string }) => (i.id === "a" ? "x" : "y") });
  expect(toasts).toEqual([
    { title: "PRs - x", body: "a" },
    { title: "PRs - y", body: "c" },
  ]);
});

test("notifyChanges: 3 lines and 'and N more', empty heading, url with panel scope, toast errors swallowed", () => {
  const toasts: any[] = [];
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i}`, s: "1" }));
  notifyChanges((t) => void toasts.push(t), "s2", [], opts);
  notifyChanges((t) => void toasts.push(t), "s2", many(5), opts);
  expect(toasts).toEqual([{ title: "PRs", body: "i0\ni1\ni2\nand 2 more" }]);
  toasts.length = 0;
  const withUrl = { ...opts, panel: "github", url: (i: { id: string }) => `https://x/${i.id}` };
  notifyChanges((t) => void toasts.push(t), "s3", [], withUrl);
  notifyChanges((t) => void toasts.push(t), "s3", many(1), withUrl);
  expect(toasts).toEqual([{ title: "PRs", body: "i0", url: "https://x/i0", scope: "panel:github" }]);
  notifyChanges(() => {
    throw new Error("boom");
  }, "s4", [], opts);
  expect(() =>
    notifyChanges(
      () => {
        throw new Error("boom");
      },
      "s4",
      many(1),
      opts,
    ),
  ).not.toThrow();
  notifyChanges((t) => void toasts.push(t), "s5", [], { ...withUrl, url: () => "https://x/{{secret}}" });
  notifyChanges((t) => void toasts.push(t), "s5", many(1), { ...withUrl, url: () => "https://x/{{secret}}" });
  expect(toasts.at(-1)).toEqual({ title: "PRs", body: "i0" });
});

test("notifyChanges keeps at most 200 scopes, least recently used first out", () => {
  const toasts: any[] = [];
  const n = (t: any) => void toasts.push(t);
  for (let i = 0; i < 201; i++) notifyChanges(n, `sc${i}`, [], opts);
  notifyChanges(n, "sc0", [{ id: "a", s: "1" }], opts);
  expect(toasts).toEqual([]);
  notifyChanges(n, "sc200", [{ id: "a", s: "1" }], opts);
  expect(toasts).toHaveLength(1);
});

test("mapLimit keeps order, limits concurrency and rejects on the first failure", async () => {
  let running = 0;
  let peak = 0;
  const out = await mapLimit([1, 2, 3, 4, 5], 2, async (x) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return x * 2;
  });
  expect(out).toEqual([2, 4, 6, 8, 10]);
  expect(peak).toBe(2);
  await expect(mapLimit([1, 2], 2, async () => Promise.reject(new Error("no")))).rejects.toThrow("no");
});
