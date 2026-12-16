import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Db } from "@kedalion/core";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations } from "../../src/ext/g5";
import {
  budgetListSchema,
  buildUsage,
  checkBudgets,
  checkLimits,
  cost,
  costUsd,
  createBudgetStore,
  cycleOf,
  detectPlanKind,
  rateFor,
  rateLimits,
  usageSchema,
} from "../../src/ext/g11";
import type { Latest, UsageSnapshot } from "../../src/types";

const NOW = new Date(2026, 11, 10, 12, 0).getTime();
const HOUR = 3_600_000;
const OPUS = "claude-opus-4-5-20251101";
const SONNET = "claude-sonnet-4-5";

function freshDb(): Db {
  const db = openDb(":memory:");
  for (const m of agentsMigrations) m.up(db);
  return db;
}

function snap(over: Partial<UsageSnapshot> = {}): UsageSnapshot {
  return {
    thresholds: { context: { warn: 20, crit: 50 }, fiveHour: { warn: 50, crit: 80 }, sevenDay: { warn: 70, crit: 90 } },
    currency: "USD",
    fallbackRate: null,
    budgets: [],
    calibrations: [],
    otherUsage: [],
    planKinds: {},
    accounts: [{ id: "a", label: "Main", email: "me@x.io" }],
    ...over,
  };
}

let seq = 0;
function msg(db: Db, o: { ts: number; output?: number; input?: number; model?: string; account?: string; project?: string; session?: string }): void {
  const account = o.account ?? "a";
  const model = o.model ?? SONNET;
  const project = o.project ?? "C:/work/app";
  db.run(
    "INSERT INTO usage_message (account, session, msg_id, ts, project, model, input, output, cache_write_5m, cache_write_1h, cache_read) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0)",
    [account, o.session ?? "s1", `m${seq++}`, o.ts, project, model, o.input ?? 0, o.output ?? 0],
  );
  const day = new Date(o.ts);
  const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  db.run(
    `INSERT INTO usage_day (account, day, project, model, input, output) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (account, day, project, model) DO UPDATE SET input = input + excluded.input, output = output + excluded.output`,
    [account, key, project, model, o.input ?? 0, o.output ?? 0],
  );
}

function sample(db: Db, ts: number, window: "5h" | "7d", percent: number, resetsAt: number | null, email: string | null = "me@x.io", account = "a"): void {
  db.run("INSERT INTO usage_limit_sample (account, ts, window, percent, resets_at, email) VALUES (?, ?, ?, ?, ?, ?)", [account, ts, window, percent, resetsAt, email]);
}

describe("pricing", () => {
  test("price rows by model id", () => {
    expect(costUsd("claude-opus-4-5-20251101", { input: 1e6, output: 0, cacheRead: 0, cacheWrite: 0 }, "2026-12-10")).toBeCloseTo(5);
    expect(costUsd("claude-opus-4-1-20250805", { input: 1e6, output: 0, cacheRead: 0, cacheWrite: 0 }, "2026-12-10")).toBeCloseTo(15);
    expect(costUsd("claude-3-opus-20240229", { input: 0, output: 1e6, cacheRead: 0, cacheWrite: 0 }, "2026-12-10")).toBeCloseTo(75);
    expect(costUsd("us.anthropic.claude-sonnet-4-5-v1:0", { input: 0, output: 1e6, cacheRead: 0, cacheWrite: 0 }, "2026-12-10")).toBeCloseTo(15);
    expect(costUsd("claude-3-5-haiku-20241022", { input: 1e6, output: 0, cacheRead: 0, cacheWrite: 0 }, "2026-12-10")).toBeCloseTo(0.8);
    expect(costUsd("claude-haiku-4-5", { input: 1e6, output: 0, cacheRead: 0, cacheWrite: 0 }, "2026-12-10")).toBeCloseTo(1);
  });

  test("unknown model is unpriced", () => {
    expect(cost("gpt-5", { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, "2026-12-10")).toBeUndefined();
  });

  test("cache write 5m x1.25, 1h x2, read x0.1", () => {
    const c = cost(SONNET, { input: 0, output: 0, cacheRead: 1e6, cacheWrite: 1e6, cacheWrite1h: 5e5 }, "2026-12-10");
    expect(c?.cacheRead).toBeCloseTo(0.3);
    expect(c?.cacheWrite).toBeCloseTo(0.5 * 3.75 + 0.5 * 6);
  });
});

describe("limits", () => {
  const reset = NOW + 2 * HOUR;

  test("crossing fires once per reset window; first observation only records", () => {
    const db = freshDb();
    sample(db, NOW - 3 * HOUR, "5h", 50, reset);
    sample(db, NOW - 2 * HOUR, "5h", 85.4, reset);
    const first = checkLimits(db, snap(), NOW);
    expect(first).toHaveLength(1);
    expect(first[0]?.title).toBe("5h limit at 85%");
    expect(first[0]?.body.startsWith("me@x.io · Resets at ")).toBe(true);
    expect(first[0]?.kind).toBe("limit");
    sample(db, NOW - HOUR, "5h", 95, reset);
    expect(checkLimits(db, snap(), NOW)).toHaveLength(0);

    const db2 = freshDb();
    sample(db2, NOW - HOUR, "7d", 92, reset);
    expect(checkLimits(db2, snap(), NOW)).toHaveLength(0);
    sample(db2, NOW - 1000, "7d", 97, reset);
    expect(checkLimits(db2, snap(), NOW)).toHaveLength(0);
  });

  test("a new reset window fires again after dropping below", () => {
    const db = freshDb();
    sample(db, NOW - 5 * HOUR, "5h", 40, reset);
    sample(db, NOW - 4 * HOUR, "5h", 90, reset);
    expect(checkLimits(db, snap(), NOW - 4 * HOUR)).toHaveLength(1);
    const next = NOW + 8 * HOUR;
    sample(db, NOW - HOUR, "5h", 10, next);
    sample(db, NOW, "5h", 99, next);
    expect(checkLimits(db, snap(), NOW)).toHaveLength(1);
  });

  test("foreign email samples are skipped, past-reset window dropped, seconds accepted", () => {
    const db = freshDb();
    sample(db, NOW - HOUR, "5h", 30, Math.floor(reset / 1000));
    sample(db, NOW - 10, "5h", 99, reset, "other@x.io");
    sample(db, NOW - HOUR, "7d", 50, NOW - 1000);
    const limits = rateLimits(db, snap(), NOW);
    expect(limits.a?.fiveHour).toEqual({ percent: 30, resetsAt: Math.floor(reset / 1000) * 1000 });
    expect(limits.a?.sevenDay).toBeUndefined();
    expect(rateLimits(db, snap({ planKinds: { a: "budget" } }), NOW).a).toBeUndefined();
  });
});

describe("budgets", () => {
  test("cycleOf day, week and month", () => {
    expect(cycleOf({ period: "day", resetDay: 1 }, NOW)).toEqual({ start: "2026-12-10", end: "2026-12-11", days: 1 });
    expect(cycleOf({ period: "week", resetDay: 1 }, NOW)).toEqual({ start: "2026-12-07", end: "2026-12-14", days: 7 });
    expect(cycleOf({ period: "week", resetDay: 4 }, NOW).start).toBe("2026-12-10");
    expect(cycleOf({ period: "month", resetDay: 15 }, NOW)).toEqual({ start: "2026-11-15", end: "2026-12-15", days: 30 });
    expect(cycleOf({ period: "month", resetDay: 1 }, NOW)).toEqual({ start: "2026-12-01", end: "2027-01-01", days: 31 });
  });

  test("put validation, replace per scope, delete", () => {
    const db = freshDb();
    const store = createBudgetStore(db, { now: () => NOW });
    const ok = store.put({ account: "", amount: 10, currency: "usd", period: "day" });
    expect(ok.ok).toBe(true);
    expect(store.put({ amount: 0, currency: "USD", period: "day" })).toEqual({ ok: false, error: "invalid" });
    expect(store.put({ amount: 5, currency: "US", period: "day" })).toEqual({ ok: false, error: "invalid" });
    expect(store.put({ amount: 5, currency: "USD", period: "month", resetDay: 29 })).toEqual({ ok: false, error: "invalid" });
    expect(store.put({ amount: 5, currency: "USD", period: "week", resetDay: 8 })).toEqual({ ok: false, error: "invalid" });
    expect(store.put({ amount: 5, currency: "USD", period: "day", warnAt: 90, critAt: 90 })).toEqual({ ok: false, error: "invalid" });
    const again = store.put({ amount: 20, currency: "USD", period: "day" });
    expect(db.all("SELECT * FROM budget")).toHaveLength(1);
    if (!ok.ok || !again.ok) throw new Error("put failed");
    expect(again.id).toBe(ok.id);
    const list = store.list(snap(), NOW);
    expect(list[0]?.amount).toBe(20);
    expect(list[0]?.warnAt).toBe(80);
    expect(budgetListSchema.parse({ budgets: list }).budgets).toHaveLength(1);
    expect(store.delete(ok.id)).toBe(true);
    expect(store.delete(ok.id)).toBe(false);
  });

  test("warn and crit fire once per cycle", () => {
    const db = freshDb();
    const store = createBudgetStore(db, { now: () => NOW });
    store.put({ amount: 10, currency: "USD", period: "day" });
    const s = snap({ budgets: store.list(snap(), NOW) });
    msg(db, { ts: NOW - HOUR, output: 400_000 });
    expect(checkBudgets(db, s, NOW)).toHaveLength(0);
    msg(db, { ts: NOW - HOUR, output: 200_000 });
    const warn = checkBudgets(db, s, NOW);
    expect(warn.map((t) => t.title)).toEqual(["daily budget at 80%"]);
    expect(warn[0]?.body).toBe("$9.00 of $10.00 daily");
    expect(checkBudgets(db, s, NOW)).toHaveLength(0);
    msg(db, { ts: NOW - HOUR, output: 200_000 });
    expect(checkBudgets(db, s, NOW).map((t) => t.title)).toEqual(["daily budget at 100%"]);
    expect(checkBudgets(db, s, NOW)).toHaveLength(0);
    expect(checkBudgets(db, s, NOW + 24 * HOUR).length).toBe(0);
  });

  test("a jump past crit fires warn and crit together, project budgets filter by path", () => {
    const db = freshDb();
    const store = createBudgetStore(db);
    store.put({ project: "C:/work/app", amount: 10, currency: "USD", period: "day" });
    msg(db, { ts: NOW - HOUR, output: 1_000_000, project: "c:\\work\\app\\sub" });
    msg(db, { ts: NOW - HOUR, output: 5_000_000, project: "C:/other" });
    const toasts = checkBudgets(db, snap({ budgets: store.list(snap(), NOW) }), NOW);
    expect(toasts.map((t) => t.title)).toEqual(["app: daily budget at 80%", "app: daily budget at 100%"]);
  });

  test("pace alert once per cycle on month budgets", () => {
    const db = freshDb();
    const store = createBudgetStore(db);
    store.put({ amount: 100, currency: "USD", period: "month", resetDay: 1 });
    msg(db, { ts: new Date(2026, 10, 30, 12).getTime(), output: 4_000_000, model: OPUS });
    msg(db, { ts: new Date(2026, 11, 5, 12).getTime(), output: 1_600_000, model: OPUS });
    const s = snap({ budgets: store.list(snap(), NOW) });
    const toasts = checkBudgets(db, s, NOW);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.kind).toBe("pace");
    expect(toasts[0]?.title).toBe("monthly budget pace");
    expect(toasts[0]?.body).toBe("On pace for $124.00 of $100.00; exceeds it on the 25th");
    expect(checkBudgets(db, s, NOW)).toHaveLength(0);
  });

  test("rateFor uses the last rate on or before the day, then the fallback", () => {
    const db = freshDb();
    db.run("INSERT INTO fx_updates (pair, at, value, live) VALUES (?, ?, ?, 1)", ["USD/EUR", new Date(2026, 11, 8, 9).getTime(), 0.9]);
    db.run("INSERT INTO fx_updates (pair, at, value, live) VALUES (?, ?, ?, 1)", ["USD/EUR", new Date(2026, 11, 9, 9).getTime(), 0.95]);
    expect(rateFor(db, "USD/EUR", "2026-12-07")).toBeUndefined();
    expect(rateFor(db, "USD/EUR", "2026-12-07", 0.8)).toBe(0.8);
    expect(rateFor(db, "USD/EUR", "2026-12-08")).toBe(0.9);
    expect(rateFor(db, "USD/EUR", "2026-12-10")).toBe(0.95);
    expect(rateFor(db, "USD/USD", "2026-12-10")).toBe(1);
  });

  test("spend converts per day; no rate without fallback", () => {
    const db = freshDb();
    const store = createBudgetStore(db);
    store.put({ amount: 100, currency: "EUR", period: "week", resetDay: 1 });
    db.run("INSERT INTO fx_updates (pair, at, value, live) VALUES (?, ?, ?, 1)", ["USD/EUR", new Date(2026, 11, 8, 9).getTime(), 0.9]);
    msg(db, { ts: new Date(2026, 11, 8, 12).getTime(), output: 1_000_000 });
    expect(store.list(snap({ currency: "EUR" }), NOW)[0]?.spent).toBeCloseTo(13.5);
    msg(db, { ts: new Date(2026, 11, 7, 12).getTime(), output: 1_000_000 });
    const noRate = store.list(snap({ currency: "EUR" }), NOW)[0];
    expect(noRate?.spent).toBeNull();
    expect(noRate?.noRate).toBe(true);
    expect(store.list(snap({ currency: "USD", fallbackRate: 0.5 }), NOW)[0]?.noRate).toBe(true);
    const fb = store.list(snap({ currency: "EUR", fallbackRate: 0.5 }), NOW)[0];
    expect(fb?.spent).toBeCloseTo(13.5 + 7.5);
  });

  test("calibration factor and noUsage, other usage offset", () => {
    const db = freshDb();
    const store = createBudgetStore(db, { now: () => NOW });
    msg(db, { ts: new Date(2026, 11, 1, 12).getTime(), output: 1_000_000 });
    expect(store.calibration.put({ account: "a", actual: 0, effectiveFrom: "2026-12-01" })).toEqual({ ok: false, error: "invalid" });
    expect(store.calibration.put({ account: "a", actual: 20, effectiveFrom: "2026-12-09" })).toEqual({ ok: false, error: "noUsage" });
    expect(store.calibration.put({ account: "a", actual: 22.5, effectiveFrom: "2026-12-01" })).toEqual({ ok: true });
    expect(db.get<{ factor: number }>("SELECT factor FROM calibration")?.factor).toBeCloseTo(1.5);
    store.put({ amount: 100, currency: "USD", period: "month", resetDay: 1 });
    expect(store.otherUsage.put({ account: "a", amount: 5, currency: "USD", effectiveFrom: "2026-12-02" })).toEqual({ ok: true });
    expect(store.otherUsage.put({ account: "a", amount: 5, currency: "usd1", effectiveFrom: "2026-12-02" })).toEqual({ ok: false, error: "invalid" });
    expect(store.list(snap(), NOW)[0]?.spent).toBeCloseTo(22.5 + 5);
    store.calibration.clear({ account: "a" });
    store.otherUsage.clear({ account: "a" });
    expect(store.list(snap(), NOW)[0]?.spent).toBeCloseTo(15);
  });

  test("dropAccount removes the account data", () => {
    const db = freshDb();
    const store = createBudgetStore(db);
    store.put({ account: "a", amount: 10, currency: "USD", period: "day" });
    store.put({ account: "b", amount: 10, currency: "USD", period: "day" });
    store.dropAccount("a");
    expect(db.all("SELECT id FROM budget")).toHaveLength(1);
  });

  test("detectPlanKind reads .claude.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-"));
    expect(detectPlanKind(dir)).toBeUndefined();
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { organizationType: "claude_max" } }));
    expect(detectPlanKind(dir)).toBe("subscription");
    const api = mkdtempSync(join(tmpdir(), "plan-"));
    mkdirSync(api, { recursive: true });
    writeFileSync(join(api, ".claude.json"), JSON.stringify({ numStartups: 3 }));
    expect(detectPlanKind(api)).toBe("budget");
  });
});

describe("buildUsage", () => {
  test("totals, top rows, burn, per-account cost and calibration", () => {
    const db = freshDb();
    msg(db, { ts: NOW - HOUR, output: 1_000_000, session: "s1" });
    msg(db, { ts: NOW - 6 * HOUR, output: 1_000_000, session: "s2", model: OPUS });
    msg(db, { ts: new Date(2026, 11, 9, 12).getTime(), output: 1_000_000, session: "s3" });
    msg(db, { ts: NOW - 2 * HOUR, output: 100, model: "mystery-model", session: "s4" });
    db.run("INSERT INTO session (id, account, path, cache_state) VALUES ('c1', 'a', 'p', ?)", [JSON.stringify({ state: "warm" })]);
    const latest = new Map<string, Latest>([
      ["c1", { account: "a", claudeSessionId: "c1", model: "m", effort: "high", version: "2", contextPercent: 12, contextWindow: null, startupContextPercent: 5, ts: NOW - 5000 }],
    ]);
    const s = snap({ calibrations: [{ account: "a", effectiveFrom: "2026-12-10", factor: 2 }], budgets: [] });
    const u = buildUsage(db, { snap: s, latest, now: NOW, projectKeys: ["C:/work/app"] });
    expect(usageSchema.parse(u)).toBeTruthy();
    expect(u.totals.today.usd).toBeCloseTo((15 + 25) * 2);
    expect(u.totals.last7.usd).toBeCloseTo(80 + 15);
    expect(u.daily).toHaveLength(30);
    expect(u.daily[29]?.usd).toBeCloseTo(80);
    expect(u.burnPerHour).toBeCloseTo((15 * 2) / 5);
    expect(u.top.sessions[0]?.session).toBe("s2");
    expect(u.top.projects[0]).toMatchObject({ key: "C:/work/app", label: "app" });
    expect(u.top.models.map((m) => m.model)).toContain(OPUS);
    expect(u.accountCost.a?.today).toBeCloseTo(80);
    expect(u.accountCost.a?.yesterday).toBeCloseTo(15);
    expect(u.spend.day).toBeCloseTo(80);
    expect(u.spend.byProject["C:/work/app"]?.month).toBeCloseTo(95);
    expect(u.unpriced).toEqual({ tokens: 100, models: ["mystery-model"] });
    expect(u.accounts[0]?.latest?.cacheState).toEqual({ state: "warm" });
    expect(u.accounts[0]?.latest?.ageMs).toBe(5000);
    expect(u.display).toEqual({ currency: "USD", rate: 1, noRate: false });
  });

  test("top rows are capped at 20", () => {
    const db = freshDb();
    for (let i = 0; i < 25; i++) msg(db, { ts: NOW - HOUR, output: 1000 * (i + 1), session: `s${i}` });
    const u = buildUsage(db, { snap: snap(), latest: new Map(), now: NOW, projectKeys: [] });
    expect(u.top.sessions).toHaveLength(20);
    expect(u.top.sessions[0]?.session).toBe("s24");
  });
});
