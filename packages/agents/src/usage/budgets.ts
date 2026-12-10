import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Db } from "@kedalion/core";
import type { UsageSnapshot, UsageToast } from "../types";
import { addDays, dayOf, dayStart, diffDays, isoWeekday } from "./dates";
import { costUsd } from "./pricing";

export type Period = "day" | "week" | "month";
export type PlanKind = "subscription" | "budget" | "both";

export interface BudgetRow {
  id: string;
  account: string;
  project: string | null;
  amount: number;
  currency: string;
  period: Period;
  resetDay: number;
  warnAt: number;
  critAt: number;
}

export interface CalibrationRow {
  account: string;
  effectiveFrom: string;
  factor: number;
}

export interface OtherUsageRow {
  account: string;
  effectiveFrom: string;
  amount: number;
  currency: string;
}

export interface Cycle {
  /** First day of the cycle (local `YYYY-MM-DD`). */
  start: string;
  /** First day after the cycle. */
  end: string;
  days: number;
}

export interface BudgetView extends BudgetRow {
  spent: number | null;
  percent: number | null;
  /** Days left in the cycle, today included. */
  daysLeft: number;
  projection: number | null;
  perDayToStay: number | null;
  noRate: boolean;
  cycleStart: string;
  cycleEnd: string;
}

type Result<E extends string> = { ok: true } | { ok: false; error: E };

export interface BudgetStore {
  list(snap: UsageSnapshot, now: number): BudgetView[];
  put(input: unknown): { ok: true; id: string } | { ok: false; error: "invalid" };
  delete(id: string): boolean;
  dropAccount(account: string): void;
  calibration: { put(input: unknown): Result<"invalid" | "noUsage">; clear(input: unknown): void };
  otherUsage: { put(input: unknown): Result<"invalid">; clear(input: unknown): void };
}

const rec = (x: unknown): Record<string, unknown> | undefined => (x && typeof x === "object" ? (x as Record<string, unknown>) : undefined);
const pick = (o: Record<string, unknown>, camel: string, snake: string): unknown => o[camel] ?? o[snake];
const num = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const CURRENCY = /^[A-Z]{3}$/;

/** A budget row of the settings snapshot or the table (camelCase or snake_case keys). */
export function parseBudget(x: unknown): BudgetRow | undefined {
  const o = rec(x);
  if (!o) return undefined;
  const id = o.id;
  const period = o.period;
  const amount = num(o.amount);
  if ((typeof id !== "string" && typeof id !== "number") || (period !== "day" && period !== "week" && period !== "month")) return undefined;
  if (amount === undefined || typeof o.currency !== "string") return undefined;
  const project = o.project;
  return {
    id: String(id),
    account: typeof o.account === "string" ? o.account : "",
    project: typeof project === "string" && project !== "" ? project : null,
    amount,
    currency: o.currency,
    period,
    resetDay: num(pick(o, "resetDay", "reset_day")) ?? 1,
    warnAt: num(pick(o, "warnAt", "warn_at")) ?? 80,
    critAt: num(pick(o, "critAt", "crit_at")) ?? 100,
  };
}

export function parseCalibration(x: unknown): CalibrationRow | undefined {
  const o = rec(x);
  if (!o) return undefined;
  const effectiveFrom = pick(o, "effectiveFrom", "effective_from");
  const factor = num(o.factor);
  if (typeof o.account !== "string" || typeof effectiveFrom !== "string" || factor === undefined) return undefined;
  return { account: o.account, effectiveFrom, factor };
}

export function parseOtherUsage(x: unknown): OtherUsageRow | undefined {
  const o = rec(x);
  if (!o) return undefined;
  const effectiveFrom = pick(o, "effectiveFrom", "effective_from");
  const amount = num(o.amount);
  if (typeof o.account !== "string" || typeof effectiveFrom !== "string" || amount === undefined || typeof o.currency !== "string") return undefined;
  return { account: o.account, effectiveFrom, amount, currency: o.currency };
}

function parseAll<T>(rows: unknown[], f: (x: unknown) => T | undefined): T[] {
  const out: T[] = [];
  for (const r of rows) {
    const v = f(r);
    if (v) out.push(v);
  }
  return out;
}

export const budgetsOf = (snap: UsageSnapshot): BudgetRow[] => parseAll(snap.budgets, parseBudget);
export const calibrationsOf = (snap: UsageSnapshot): CalibrationRow[] => parseAll(snap.calibrations, parseCalibration);
export const otherUsageOf = (snap: UsageSnapshot): OtherUsageRow[] => parseAll(snap.otherUsage, parseOtherUsage);

/** Calibration factor of an account on a day: the greatest `effective_from` on or before it, else 1. */
export function factorFor(cals: readonly CalibrationRow[], account: string, day: string): number {
  let best: CalibrationRow | undefined;
  for (const c of cals) {
    if (c.account === account && c.effectiveFrom <= day && (!best || c.effectiveFrom > best.effectiveFrom)) best = c;
  }
  return best ? best.factor : 1;
}

/** Last `fx_updates` rate of `pair` (`USD/EUR`) on or before the local day; `fallback` when none; 1 for `X/X`. */
export function rateFor(db: Db, pair: string, day: string, fallback?: number | null): number | undefined {
  const [base, quote] = pair.split("/");
  if (base && base === quote) return 1;
  const next = dayStart(addDays(day, 1));
  if (next !== undefined) {
    const row = db.get<{ value: number }>("SELECT value FROM fx_updates WHERE pair = ? AND at < ? ORDER BY at DESC LIMIT 1", [pair, next]);
    if (row && row.value > 0) return row.value;
  }
  return fallback != null && fallback > 0 ? fallback : undefined;
}

/** The cycle of a budget that contains `now`. */
export function cycleOf(b: Pick<BudgetRow, "period" | "resetDay">, now: number): Cycle {
  const today = dayOf(now);
  if (b.period === "day") return { start: today, end: addDays(today, 1), days: 1 };
  if (b.period === "week") {
    const back = (isoWeekday(today) - b.resetDay + 7) % 7;
    const start = addDays(today, -back);
    return { start, end: addDays(start, 7), days: 7 };
  }
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const startDate = d >= b.resetDay ? new Date(y, m - 1, b.resetDay) : new Date(y, m - 2, b.resetDay);
  const endDate = new Date(startDate.getFullYear(), startDate.getMonth() + 1, b.resetDay);
  const start = dayOf(startDate.getTime());
  const end = dayOf(endDate.getTime());
  return { start, end, days: diffDays(start, end) };
}

const normPath = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** True when a ledger path is the project key or inside it. */
export function inProject(path: string | null | undefined, key: string): boolean {
  if (!path) return false;
  const p = normPath(path);
  const k = normPath(key);
  return p === k || p.startsWith(`${k}/`);
}

interface MessageRow {
  account: string;
  ts: number;
  project: string | null;
  model: string | null;
  input: number;
  output: number;
  cache_write_5m: number;
  cache_write_1h: number;
  cache_read: number;
}

export function messageUsd(r: MessageRow | { model: string | null; input: number; output: number; cache_write_5m: number; cache_write_1h: number; cache_read: number }, day: string): number | undefined {
  return costUsd(r.model, { input: r.input, output: r.output, cacheRead: r.cache_read, cacheWrite: r.cache_write_5m + r.cache_write_1h, cacheWrite1h: r.cache_write_1h }, day);
}

const MESSAGE_COLUMNS = "account, ts, project, model, input, output, cache_write_5m, cache_write_1h, cache_read";

export interface SpendContext {
  db: Db;
  cals: readonly CalibrationRow[];
  others: readonly OtherUsageRow[];
  currency: string;
  fallbackRate: number | null;
}

/** Spend of a budget in its own currency over a cycle; undefined when a needed rate is missing ("no rate"). */
export function spend(ctx: SpendContext, b: BudgetRow, cycle: Cycle): number | undefined {
  const from = dayStart(cycle.start) ?? 0;
  const to = dayStart(cycle.end) ?? 0;
  const fb = b.currency === ctx.currency ? ctx.fallbackRate : null;
  const pair = `USD/${b.currency}`;
  const rates = new Map<string, number | undefined>();
  const rateOn = (day: string): number | undefined => {
    if (!rates.has(day)) rates.set(day, rateFor(ctx.db, pair, day, fb));
    return rates.get(day);
  };
  const where = b.account ? "ts >= ? AND ts < ? AND account = ?" : "ts >= ? AND ts < ?";
  const rows = ctx.db.all<MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM usage_message WHERE ${where}`, b.account ? [from, to, b.account] : [from, to]);
  let total = 0;
  for (const r of rows) {
    if (b.project && !inProject(r.project, b.project)) continue;
    const day = dayOf(r.ts);
    const usd = messageUsd(r, day);
    if (usd === undefined) continue;
    const rate = rateOn(day);
    if (rate === undefined) return undefined;
    total += usd * factorFor(ctx.cals, r.account, day) * rate;
  }
  if (!b.project) {
    for (const o of ctx.others) {
      if (o.effectiveFrom < cycle.start || o.effectiveFrom >= cycle.end) continue;
      if (b.account && o.account !== b.account) continue;
      if (o.currency === b.currency) {
        total += o.amount;
        continue;
      }
      const ofx = o.currency === "USD" ? 1 : rateFor(ctx.db, `USD/${o.currency}`, o.effectiveFrom, o.currency === ctx.currency ? ctx.fallbackRate : null);
      const bfx = rateOn(o.effectiveFrom);
      if (ofx === undefined || bfx === undefined) return undefined;
      total += (o.amount / ofx) * bfx;
    }
  }
  return total;
}

export function budgetView(ctx: SpendContext, b: BudgetRow, now: number): BudgetView {
  const cycle = cycleOf(b, now);
  const spent = spend(ctx, b, cycle);
  const today = dayOf(now);
  const daysLeft = Math.max(1, diffDays(today, cycle.end));
  const elapsed = Math.max(1, diffDays(cycle.start, today) + 1);
  const view: BudgetView = {
    ...b,
    spent: spent ?? null,
    percent: spent === undefined ? null : (spent / b.amount) * 100,
    daysLeft,
    projection: spent === undefined ? null : spent + (daysLeft - 1) * (spent / elapsed),
    perDayToStay: spent === undefined ? null : Math.max(0, b.amount - spent) / daysLeft,
    noRate: spent === undefined,
    cycleStart: cycle.start,
    cycleEnd: cycle.end,
  };
  return view;
}

export function budgetViews(ctx: SpendContext, budgets: readonly BudgetRow[], now: number): BudgetView[] {
  return budgets.map((b) => budgetView(ctx, b, now));
}

const PERIOD_WORD: Record<Period, string> = { day: "daily", week: "weekly", month: "monthly" };

function symbolOf(currency: string): string {
  try {
    const part = new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((p) => p.type === "currency");
    return part?.value ?? currency;
  } catch {
    return currency;
  }
}

function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th"}`;
}

const projectLabel = (key: string): string => normPath(key).split("/").filter(Boolean).pop() ?? key;

/** Warn/crit/pace toasts, each once per budget and cycle (`budget_fired`). */
export function checkBudgets(db: Db, snap: UsageSnapshot, now: number): UsageToast[] {
  const ctx: SpendContext = { db, cals: calibrationsOf(snap), others: otherUsageOf(snap), currency: snap.currency, fallbackRate: snap.fallbackRate };
  const toasts: UsageToast[] = [];
  const fire = (id: string, cycleStart: string, level: string): boolean =>
    db.run("INSERT OR IGNORE INTO budget_fired (budget_id, cycle_start, level) VALUES (?, ?, ?)", [id, cycleStart, level]).changes > 0;
  for (const b of budgetsOf(snap)) {
    const v = budgetView(ctx, b, now);
    if (v.spent === null || v.percent === null) continue;
    const sym = symbolOf(b.currency);
    const prefix = b.project ? `${projectLabel(b.project)}: ` : "";
    const word = PERIOD_WORD[b.period];
    for (const [level, at] of [["warn", b.warnAt], ["crit", b.critAt]] as const) {
      if (v.percent < at || !fire(b.id, v.cycleStart, level)) continue;
      toasts.push({ title: `${prefix}${word} budget at ${at}%`, body: `${sym}${v.spent.toFixed(2)} of ${sym}${b.amount.toFixed(2)} ${word}`, kind: "budget" });
    }
    if (b.period === "day" || v.projection === null) continue;
    const daysInto = diffDays(v.cycleStart, dayOf(now));
    if (daysInto < 2 || v.spent >= b.amount || v.projection <= b.amount) continue;
    if (!fire(b.id, v.cycleStart, "pace")) continue;
    const avg = v.spent / (daysInto + 1);
    const exceeds = new Date(dayStart(addDays(v.cycleStart, Math.max(0, Math.ceil(b.amount / avg) - 1))) ?? now);
    toasts.push({
      title: `${prefix}${word} budget pace`,
      body: `On pace for ${sym}${v.projection.toFixed(2)} of ${sym}${b.amount.toFixed(2)}; exceeds it on the ${ordinal(exceeds.getDate())}`,
      kind: "pace",
    });
  }
  return toasts;
}

/** `subscription` when `<configDir>/.claude.json` has an `oauthAccount` of a `claude_*` organization, `budget` without one; undefined when unreadable. */
export function detectPlanKind(configDir: string): "subscription" | "budget" | undefined {
  const candidates = [join(configDir, ".claude.json")];
  if (basename(configDir) === ".claude") candidates.push(join(dirname(configDir), ".claude.json"));
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const json = rec(JSON.parse(readFileSync(file, "utf8")));
      if (!json) continue;
      const oauth = rec(json.oauthAccount);
      if (!oauth) return "budget";
      const org = oauth.organizationType;
      return typeof org === "string" && org.startsWith("claude_") ? "subscription" : "budget";
    } catch {
      continue;
    }
  }
  return undefined;
}

export function effectivePlanKind(pref: PlanKind | null | undefined, detected: "subscription" | "budget" | undefined): PlanKind {
  return pref ?? detected ?? "subscription";
}

const randomId = (): string => randomUUID().replace(/-/g, "").slice(0, 8);
const isInt = (n: number | undefined, min: number, max: number): n is number => n !== undefined && Number.isInteger(n) && n >= min && n <= max;
const accountOf = (x: unknown): string | undefined => (typeof x === "string" ? x : typeof rec(x)?.account === "string" ? (rec(x)?.account as string) : undefined);

interface BudgetDbRow {
  id: string;
  account: string;
  project: string | null;
  amount: number;
  currency: string;
  period: string;
  reset_day: number | null;
  warn_at: number | null;
  crit_at: number | null;
}

export function createBudgetStore(db: Db, opts: { now?: () => number } = {}): BudgetStore {
  const clock = opts.now ?? Date.now;
  const budgetRows = (): BudgetRow[] => parseAll(db.all<BudgetDbRow>("SELECT * FROM budget ORDER BY rowid"), parseBudget);
  const calRows = (): CalibrationRow[] => parseAll(db.all("SELECT account, effective_from, factor FROM calibration"), parseCalibration);
  const otherRows = (): OtherUsageRow[] => parseAll(db.all("SELECT account, effective_from, amount, currency FROM other_usage"), parseOtherUsage);

  return {
    list(snap, now) {
      const ctx: SpendContext = { db, cals: calRows(), others: otherRows(), currency: snap.currency, fallbackRate: snap.fallbackRate };
      return budgetViews(ctx, budgetRows(), now);
    },
    put(input) {
      const o = rec(input);
      if (!o) return { ok: false, error: "invalid" };
      const account = o.account === undefined || o.account === null ? "" : o.account;
      const project = o.project === undefined || o.project === null || o.project === "" ? null : o.project;
      if (typeof account !== "string" || (project !== null && typeof project !== "string")) return { ok: false, error: "invalid" };
      const amount = num(o.amount);
      if (amount === undefined || amount <= 0) return { ok: false, error: "invalid" };
      const currency = typeof o.currency === "string" ? o.currency.toUpperCase() : "";
      if (!CURRENCY.test(currency)) return { ok: false, error: "invalid" };
      const period = o.period;
      if (period !== "day" && period !== "week" && period !== "month") return { ok: false, error: "invalid" };
      let resetDay = 1;
      if (period !== "day") {
        const rd = num(o.resetDay ?? 1);
        if (!isInt(rd, 1, period === "week" ? 7 : 28)) return { ok: false, error: "invalid" };
        resetDay = rd;
      }
      const warnAt = num(o.warnAt ?? 80);
      const critAt = num(o.critAt ?? 100);
      if (!isInt(warnAt, 1, 1000) || !isInt(critAt, 1, 1000) || critAt <= warnAt) return { ok: false, error: "invalid" };
      const given = o.id === undefined || o.id === null || o.id === "" ? undefined : typeof o.id === "string" || typeof o.id === "number" ? String(o.id) : null;
      if (given === null) return { ok: false, error: "invalid" };
      return db.transaction(() => {
        const same = db.get<{ id: string }>("SELECT id FROM budget WHERE account = ? AND coalesce(project, '') = ? AND period = ?", [account, project ?? "", period]);
        const id = given ?? same?.id ?? randomId();
        if (same && same.id !== id) {
          db.run("DELETE FROM budget WHERE id = ?", [same.id]);
          db.run("DELETE FROM budget_fired WHERE budget_id = ?", [same.id]);
        }
        db.run(
          "INSERT OR REPLACE INTO budget (id, account, project, amount, currency, period, reset_day, warn_at, crit_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [id, account, project, amount, currency, period, resetDay, warnAt, critAt],
        );
        return { ok: true as const, id };
      });
    },
    delete(id) {
      return db.transaction(() => {
        const r = db.run("DELETE FROM budget WHERE id = ?", [id]);
        db.run("DELETE FROM budget_fired WHERE budget_id = ?", [id]);
        return r.changes > 0;
      });
    },
    dropAccount(account) {
      db.transaction(() => {
        db.run("DELETE FROM budget_fired WHERE budget_id IN (SELECT id FROM budget WHERE account = ?)", [account]);
        db.run("DELETE FROM budget WHERE account = ?", [account]);
        db.run("DELETE FROM calibration WHERE account = ?", [account]);
        db.run("DELETE FROM other_usage WHERE account = ?", [account]);
        db.run("DELETE FROM usage_limit_sample WHERE account = ?", [account]);
        db.run("DELETE FROM limit_fired WHERE account = ?", [account]);
      });
    },
    calibration: {
      put(input) {
        const o = rec(input);
        const actual = num(o?.actual);
        const from = o?.effectiveFrom;
        const account = o?.account;
        if (!o || typeof account !== "string" || account === "" || actual === undefined || actual <= 0) return { ok: false, error: "invalid" };
        if (typeof from !== "string") return { ok: false, error: "invalid" };
        const start = dayStart(from);
        if (start === undefined) return { ok: false, error: "invalid" };
        const rows = db.all<MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM usage_message WHERE account = ? AND ts >= ? AND ts < ?`, [account, start, clock()]);
        let estimate = 0;
        for (const r of rows) estimate += messageUsd(r, dayOf(r.ts)) ?? 0;
        if (estimate <= 0) return { ok: false, error: "noUsage" };
        db.run("INSERT OR REPLACE INTO calibration (account, effective_from, factor) VALUES (?, ?, ?)", [account, from, actual / estimate]);
        return { ok: true };
      },
      clear(input) {
        const account = accountOf(input);
        if (account !== undefined) db.run("DELETE FROM calibration WHERE account = ?", [account]);
      },
    },
    otherUsage: {
      put(input) {
        const o = rec(input);
        const amount = num(o?.amount);
        const currency = typeof o?.currency === "string" ? o.currency.toUpperCase() : "";
        const from = o?.effectiveFrom;
        const account = o?.account;
        if (!o || typeof account !== "string" || account === "" || amount === undefined || amount <= 0 || !CURRENCY.test(currency)) return { ok: false, error: "invalid" };
        if (typeof from !== "string" || dayStart(from) === undefined) return { ok: false, error: "invalid" };
        db.run("INSERT OR REPLACE INTO other_usage (account, effective_from, amount, currency) VALUES (?, ?, ?, ?)", [account, from, amount, currency]);
        return { ok: true };
      },
      clear(input) {
        const account = accountOf(input);
        if (account !== undefined) db.run("DELETE FROM other_usage WHERE account = ?", [account]);
      },
    },
  };
}
