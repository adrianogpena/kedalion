import { afterEach, beforeEach, expect, test } from "bun:test";
import { AppError } from "@kedalion/contract";
import {
  baseInterval,
  cleanFxConfig,
  collectorStateTopic,
  createBaseline,
  defineSource,
  forgetChanges,
  fxDeps,
  fxSource,
  notifyChanges,
  resetNotifyChanges,
  seedChanges,
  setBaselineMode,
} from "../src";
import { counting, flush, setup } from "./helpers";

const saved = { ...fxDeps, db: undefined };
beforeEach(() => {
  fxDeps.db = undefined;
  resetNotifyChanges();
  setBaselineMode("clean");
});
afterEach(() => Object.assign(fxDeps, saved));

test("minIntervalMs replaces the 60 s floor; a ttl function gets config and data", async () => {
  expect(baseInterval(1000, undefined, 500)).toBe(1000);
  const s = setup();
  const seen: unknown[] = [];
  const { source, calls } = counting({
    minIntervalMs: 1000,
    ttl: (config, data) => {
      seen.push([config, data]);
      return 5000;
    },
  });
  s.host.addSource(source);
  const key = s.host.register("demo", { n: 2 });
  s.host.subscribe(key, () => {});
  await flush();
  calls[0]!.resolve({ v: 1 });
  await flush();
  expect(s.pending()).toEqual([5000]);
  expect(seen.at(-1)).toEqual([{ n: 2 }, { v: 1 }]);
});

test("a ttl function returning undefined sets no timer; defineSource checks only a number ttl", async () => {
  const s = setup();
  const { source, calls } = counting({ ttl: () => undefined });
  s.host.addSource(source);
  s.host.subscribe(s.host.register("demo"), () => {});
  await flush();
  calls[0]!.resolve({});
  await flush();
  expect(s.pending()).toEqual([]);
  expect(() => defineSource({ id: "x", ttl: () => 0, clean: () => ({}), fetch: async () => ({}) })).not.toThrow();
  expect(() => defineSource({ id: "x", ttl: 0, clean: () => ({}), fetch: async () => ({}) })).toThrow();
});

test("without unchangedBackoff the interval does not stretch", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  s.host.subscribe(s.host.register("demo"), () => {});
  await flush();
  for (let i = 0; i < 3; i++) {
    calls[i]!.resolve({ same: true });
    await flush();
    expect(s.pending()).toEqual([60_000]);
    await s.advance(60_000);
  }
});

test("fetch context: key, manual and hold", async () => {
  const s = setup();
  const ctxs: { key: string; manual: boolean }[] = [];
  let hold = 0;
  const { source } = counting();
  s.host.addSource({
    ...source,
    fetch: async (_c, fc) => {
      ctxs.push({ key: fc.key, manual: fc.manual });
      if (hold) fc.hold(hold);
      return { v: ctxs.length };
    },
  });
  const key = s.host.register("demo");
  hold = 600_000;
  s.host.subscribe(key, () => {});
  await flush();
  expect(ctxs).toEqual([{ key, manual: false }]);
  expect(s.host.initial(key)).toEqual({ v: 1 });
  expect(s.pending()).toEqual([600_000]);
  hold = 0;
  await s.host.refresh(key);
  expect(ctxs[1]).toEqual({ key, manual: true });
});

test("an AppError with params.retryAfterMs counts as Retry-After", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  s.host.subscribe(s.host.register("demo"), () => {});
  await flush();
  calls[0]!.reject(new AppError("internal", "limited", "slow down", undefined, { retryAfterMs: 600_000 }));
  await flush();
  expect(s.pending()).toEqual([600_000]);
});

test("collector state: ok after success, error after failure keeps fetchedAt, aborted publishes nothing", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const key = s.host.register("demo");
  expect(collectorStateTopic.name).toBe("collectorState");
  const off = s.host.subscribe(key, () => {});
  await flush();
  calls[0]!.reject(new AppError("invalid", "bad", "Nope"));
  await flush();
  expect(s.states.at(-1)).toEqual({ name: `collectorState.${key}`, data: { ok: false, error: { code: "bad", message: "Nope" }, fetchedAt: null } });
  expect(s.host.state(key)).toEqual({ ok: false, error: { code: "bad", message: "Nope" }, fetchedAt: null });
  const first = s.host.refresh(key);
  await flush();
  calls[1]!.resolve({ v: 1 });
  await first;
  const at = s.now();
  expect(s.states.at(-1)!.data).toEqual({ ok: true, fetchedAt: at });
  const refetch = s.host.refresh(key);
  await flush();
  calls[2]!.reject(new Error("boom"));
  await refetch;
  expect(s.states.at(-1)!.data).toEqual({ ok: false, error: { code: "internal", message: "boom" }, fetchedAt: at });
  const count = s.states.length;
  const again = s.host.refresh(key);
  await flush();
  off();
  await again;
  expect(s.states).toHaveLength(count);
});

test("drop clears cache and backoff, refetches subscribed keys only", async () => {
  const s = setup();
  const { source, calls } = counting();
  s.host.addSource(source);
  const a = s.host.register("demo", { n: 1 });
  const b = s.host.register("demo", { n: 2 });
  s.host.subscribe(a, () => {});
  await flush();
  calls[0]!.resolve({ v: 1 });
  await flush();
  s.m.db.run("insert into collector_cache (key, value, fetched_at) values (?, ?, ?)", [b, JSON.stringify({ v: 9 }), 1]);
  const dropped = s.host.drop((e) => e.sourceId === "demo");
  await flush();
  expect(calls).toHaveLength(2);
  expect(calls[1]!.config).toEqual({ n: 1 });
  calls[1]!.resolve({ v: 2 });
  await dropped;
  expect(s.m.db.get("select key from collector_cache where key = ?", [b])).toBeFalsy();
  expect(s.host.initial(b)).toBeUndefined();
  expect(s.host.initial(a)).toEqual({ v: 2 });
});

test("baseline reset removes the key and key|... rows and seeds next", () => {
  const s = setup();
  const b = createBaseline(s.m.db, s.now);
  b.consume("k", { a: 1 });
  b.consume("k|x", { a: 2 });
  b.consume("k2", { a: 3 });
  b.reset("k");
  expect(b.load("k")).toBeUndefined();
  expect(b.load("k|x")).toBeUndefined();
  expect(b.load("k2")).toEqual({ a: 3 });
  expect(b.pending("k")).toBe(true);
  expect(b.consume("k", { a: 4 })).toEqual({ phase: "seed" });
  setBaselineMode("ask");
  b.reset("k");
  expect(b.consume("k", { a: 5 })).toEqual({ phase: "wait" });
});

test("seedChanges and forgetChanges", () => {
  const toasts: unknown[] = [];
  const opts = { key: (i: { id: string; v: string }) => i.id, sig: (i: { id: string; v: string }) => i.v, title: "T", line: (i: { id: string; v: string }) => i.id };
  seedChanges("s", { a: "1" });
  notifyChanges((t) => void toasts.push(t), "s", [{ id: "a", v: "2" }], opts);
  expect(toasts).toHaveLength(1);
  seedChanges("s|x", { a: "1" });
  forgetChanges("s");
  notifyChanges((t) => void toasts.push(t), "s", [{ id: "a", v: "3" }], opts);
  notifyChanges((t) => void toasts.push(t), "s|x", [{ id: "a", v: "3" }], opts);
  expect(toasts).toHaveLength(1);
});

test("fx apiKey vault reference: kept when valid, resolved at fetch, missing means no key", async () => {
  expect(cleanFxConfig({ quote: "EUR", apiKey: { $vault: "fx.key" } }).apiKey).toEqual({ $vault: "fx.key" });
  expect(cleanFxConfig({ apiKey: { $vault: "bad ref!" } }).apiKey).toBeUndefined();
  const urls: { url: string; auth: unknown }[] = [];
  fxDeps.fetch = (async (url: string, init?: { headers?: Record<string, string> }) => {
    urls.push({ url: String(url), auth: init?.headers?.authorization });
    return new Response(JSON.stringify({ values: [{ datetime: "2026-06-10", close: "1.5" }] }), { status: 200 });
  }) as unknown as typeof fetch;
  fxDeps.secret = async (ref) => (ref === "fx.key" ? "sekret" : undefined);
  const fc = { signal: new AbortController().signal, partial() {}, now: () => 0, key: "k", manual: false, hold() {} };
  const config = cleanFxConfig({ base: "USD", quote: "EUR", apiKey: { $vault: "fx.key" } });
  const data = await fxSource.fetch(config, fc);
  expect(urls[0]!.auth).toBe("apikey sekret");
  expect(data.nextRefreshMs).toBeUndefined();
  urls.length = 0;
  fxDeps.secret = async () => undefined;
  fxDeps.fetch = (async (url: string, init?: { headers?: Record<string, string> }) => {
    urls.push({ url: String(url), auth: init?.headers?.authorization });
    return new Response(JSON.stringify({ rates: {} }), { status: 200 });
  }) as unknown as typeof fetch;
  const none = await fxSource.fetch(config, fc);
  expect(urls[0]!.auth).toBeUndefined();
  expect(none.nextRefreshMs).toBe(3_600_000);
});
