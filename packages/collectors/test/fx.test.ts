import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  cleanFxConfig,
  collectorRoutes,
  collectorsHost,
  collectorsModule,
  endpointsOf,
  fxDeps,
  fxHistory,
  fxSource,
  hasFxTable,
  localDay,
  mapSeries,
  mapTwelveData,
  parseTrack,
  recordFx,
  summarize,
} from "../src";
import { createTestModuleContext } from "@kedalion/core/testing";
import { coreMigration1 } from "@kedalion/core";
import { flush, setup } from "./helpers";

const NOW = new Date(2026, 5, 10, 12, 0, 0).getTime();
const DAY = 86_400_000;
const saved = { ...fxDeps, db: undefined };

beforeEach(() => {
  fxDeps.db = undefined;
});
afterEach(() => Object.assign(fxDeps, saved));

const table = (db: { exec(s: string): void }) =>
  db.exec("create table fx_updates (pair text, at integer, value real, live integer, primary key (pair, at))");

test("config cleaning", () => {
  expect(cleanFxConfig(undefined)).toEqual({ base: "USD", quote: "", track: "", days: 30 });
  expect(cleanFxConfig({ base: "eur", quote: "brl", track: "usd/jpy, GBP-BRL USD>JPY eur>eur", days: 90, apiKey: " k " })).toEqual({
    base: "EUR",
    quote: "BRL",
    track: "USD>JPY GBP>BRL",
    days: 90,
    apiKey: "k",
  });
  expect(cleanFxConfig({ base: "x", quote: "12", days: 5 })).toEqual({ base: "USD", quote: "", track: "", days: 30 });
  expect(parseTrack("EUR>BRL", "EUR>BRL")).toEqual([]);
});

test("mappers and summary", () => {
  expect(mapSeries({ rates: { "2026-01-02": { BRL: 6 }, "2026-01-01": { BRL: 5 } } }, "USD", "BRL")).toEqual({
    base: "USD",
    quote: "BRL",
    dates: ["2026-01-01", "2026-01-02"],
    values: [5, 6],
  });
  expect(mapTwelveData({ values: [{ datetime: "2026-01-02 00:00:00", close: "6" }, { datetime: "2026-01-01", close: "5" }] }, "USD", "BRL").values).toEqual([5, 6]);
  expect(summarize([5, 6])).toEqual({ value: 6, change: 1, percent: 20 });
  expect(summarize([])).toBeUndefined();
  expect(endpointsOf({})).toEqual({ daily: "https://api.frankfurter.app", live: "https://api.twelvedata.com" });
  expect(endpointsOf({ dashboard: { endpoints: { fxDaily: "http://x/", fxLive: "nope" } } })).toEqual({ daily: "http://x", live: "https://api.twelvedata.com" });
});

test("prune keeps the last rate of each local day and never a day's last", () => {
  const s = setup();
  table(s.m.db);
  const [d0] = localDay(NOW);
  recordFx(s.m.db, "USD/BRL", d0 + 1000, 5.0, false);
  recordFx(s.m.db, "USD/BRL", d0 + 2000, 5.1, false);
  recordFx(s.m.db, "USD/BRL", d0 + 3000, 5.2, true);
  recordFx(s.m.db, "USD/BRL", d0 + DAY + 1000, 5.3, false);
  recordFx(s.m.db, "USD/EUR", d0 + 1000, 0.9, false);
  const rows = s.m.db.all<{ pair: string; at: number; value: number }>("select pair, at, value from fx_updates order by pair, at");
  expect(rows.map((r) => [r.pair, r.value])).toEqual([
    ["USD/BRL", 5.2],
    ["USD/BRL", 5.3],
    ["USD/EUR", 0.9],
  ]);
  recordFx(s.m.db, "USD/BRL", d0 + 500, 4.0, false);
  expect(s.m.db.all("select 1 from fx_updates where pair = 'USD/BRL' and at < ?", [d0 + DAY]).length).toBe(1);
});

test("a missing fx_updates table skips the insert", () => {
  const s = setup();
  expect(hasFxTable(s.m.db)).toBe(false);
  recordFx(s.m.db, "USD/BRL", NOW, 5, false);
  expect(fxHistory(s.m.db, cleanFxConfig({ quote: "BRL" }), NOW)).toEqual({ updates: [], dates: [], values: [] });
});

test("fetch writes main and tracked pairs to fx_updates; history reads them back", async () => {
  const s = setup();
  table(s.m.db);
  const urls: string[] = [];
  fxDeps.db = s.m.db;
  fxDeps.now = () => NOW;
  fxDeps.fetch = (async (url: string) => {
    urls.push(url);
    const q = /to=([A-Z]{3})/.exec(url)![1]!;
    return Response.json({ rates: { "2026-06-09": { [q]: 5 }, "2026-06-10": { [q]: 6 } } });
  }) as unknown as typeof fetch;
  const config = cleanFxConfig({ base: "USD", quote: "BRL", track: "EUR>BRL", days: 7 });
  const data = await fxSource.fetch(config, { signal: new AbortController().signal, partial() {}, now: () => NOW, key: "k", manual: false, hold() {} });
  expect(urls[0]).toBe("https://api.frankfurter.app/2026-06-03..?from=USD&to=BRL");
  expect(data.values).toEqual([5, 6]);
  expect(data.tracked.map((t) => `${t.base}/${t.quote}`)).toEqual(["EUR/BRL"]);
  expect(data.nextRefreshMs).toBe(3_600_000);
  const rows = s.m.db.all<{ pair: string; value: number }>("select pair, value from fx_updates order by pair");
  expect(rows).toEqual([
    { pair: "EUR/BRL", value: 6 },
    { pair: "USD/BRL", value: 6 },
  ]);
  const h = fxHistory(s.m.db, config, NOW);
  expect(h.updates).toHaveLength(1);
  expect(h.updates[0]!.value).toBe(6);
  expect(h.dates).toHaveLength(1);
});

test("with a key the live provider is used and falls back silently", async () => {
  fxDeps.now = () => NOW;
  const seen: { url: string; auth?: string }[] = [];
  let live = true;
  fxDeps.fetch = (async (url: string, init?: RequestInit) => {
    seen.push({ url, auth: (init?.headers as Record<string, string>)?.authorization });
    if (url.includes("twelvedata")) return live ? Response.json({ values: [{ datetime: "2026-06-10", close: "6" }] }) : new Response("no", { status: 500 });
    return Response.json({ rates: { "2026-06-10": { BRL: 7 } } });
  }) as unknown as typeof fetch;
  const config = cleanFxConfig({ quote: "BRL", apiKey: "K" });
  const sig = new AbortController().signal;
  const a = await fxSource.fetch(config, { signal: sig, partial() {}, now: () => NOW, key: "k", manual: false, hold() {} });
  expect(a.live).toBe(true);
  expect(seen[0]).toEqual({ url: "https://api.twelvedata.com/time_series?symbol=USD/BRL&interval=1day&outputsize=31", auth: "apikey K" });
  expect(a.nextRefreshMs).toBeUndefined();
  live = false;
  const b = await fxSource.fetch(config, { signal: sig, partial() {}, now: () => NOW, key: "k", manual: false, hold() {} });
  expect(b.values).toEqual([7]);
  expect(b.live).toBeUndefined();
});

test("an empty quote fetches nothing", async () => {
  let n = 0;
  fxDeps.fetch = (async () => void n++) as unknown as typeof fetch;
  const data = await fxSource.fetch(cleanFxConfig({}), { signal: new AbortController().signal, partial() {}, now: () => NOW, key: "k", manual: false, hold() {} });
  expect(data.values).toEqual([]);
  expect(n).toBe(0);
});

test("a 429 from the daily provider is a RateLimited failure with its Retry-After", async () => {
  fxDeps.fetch = (async () => new Response("x", { status: 429, headers: { "retry-after": "120" } })) as unknown as typeof fetch;
  const err = await fxSource.fetch(cleanFxConfig({ quote: "BRL" }), { signal: new AbortController().signal, partial() {}, now: () => NOW, key: "k", manual: false, hold() {} }).catch((e) => e);
  expect(err.name).toBe("RateLimited");
  expect(err.retryAfterMs).toBe(120_000);
});

test("module start registers sources, fills ctx.subscribe and serves the routes", async () => {
  const m = createTestModuleContext({ modules: [collectorsModule] });
  coreMigration1.up(m.db);
  fxDeps.fetch = (async () => Response.json({ rates: { "2026-06-10": { BRL: 7 } } })) as unknown as typeof fetch;
  await collectorsModule.start!(m);
  const found = collectorRoutes.find((r) => r.def.id === "collectors.register")!;
  const reg = { handler: found.handler as (i: unknown) => unknown };
  const { key } = (await reg.handler({ source: "fx", config: { quote: "brl" } })) as { key: string };
  expect(key).toMatch(/^fx:[0-9a-f]{16}$/);
  expect(await reg.handler({ source: "fx", config: { quote: "BRL" } })).toEqual({ key });
  await expect(Promise.resolve().then(() => reg.handler({ source: "nope" }))).rejects.toMatchObject({ kind: "notfound" });
  const got: unknown[] = [];
  const off = m.ctx.subscribe(key, (d) => void got.push(d));
  await new Promise((r) => setTimeout(r, 20));
  await flush();
  expect((got[0] as { values: number[] }).values).toEqual([7]);
  expect(m.published.some((p) => p.name === `collector.${key}`)).toBe(true);
  off();
  collectorsHost.get().stop();
  m.dispose();
});
