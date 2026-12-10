import type { Db } from "@kedalion/core";
import type { Latest, UsageSnapshot } from "../types";
import {
  budgetViews,
  budgetsOf,
  calibrationsOf,
  factorFor,
  inProject,
  messageUsd,
  otherUsageOf,
  rateFor,
  type BudgetView,
  type CalibrationRow,
  type OtherUsageRow,
  type PlanKind,
  type SpendContext,
} from "./budgets";
import { addDays, dayOf, dayStart } from "./dates";
import { rateLimits, type AccountLimits } from "./limits";

export interface Totals {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  usd: number;
}

export interface AccountUsage {
  id: string;
  label: string;
  planKind: PlanKind;
  detectedPlanKind: "subscription" | "budget" | null;
  limits: AccountLimits;
  latest: {
    model: string | null;
    effort: string | null;
    version: string | null;
    contextPercent: number | null;
    startupContextPercent: number | null;
    cacheState: unknown;
    ageMs: number;
  } | null;
  summary: { today: Totals; last7: Totals; last30: Totals };
}

export interface UsageObject {
  display: { currency: string; rate: number | null; noRate: boolean };
  accounts: AccountUsage[];
  totals: { today: Totals; last7: Totals; last30: Totals };
  daily: { day: string; usd: number }[];
  burnPerHour: number;
  top: {
    sessions: { account: string; session: string; project: string; usd: number }[];
    projects: { key: string; label: string; usd: number }[];
    models: { model: string; usd: number }[];
  };
  spend: { day: number; month: number; byProject: Record<string, { day: number; month: number }> };
  accountCost: Record<string, { today: number; yesterday: number }>;
  budgets: BudgetView[];
  calibration: CalibrationRow[];
  otherUsage: OtherUsageRow[];
  unpriced: { tokens: number; models: string[] };
}

export const TOP = 20;
const BURN_HOURS = 5;

interface DayRow {
  account: string;
  day: string;
  project: string;
  model: string;
  input: number;
  output: number;
  cache_write_5m: number;
  cache_write_1h: number;
  cache_read: number;
}

const emptyTotals = (): Totals => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, usd: 0 });

function add(t: Totals, r: DayRow, usd: number): void {
  t.input += r.input;
  t.output += r.output;
  t.cacheWrite += r.cache_write_5m + r.cache_write_1h;
  t.cacheRead += r.cache_read;
  t.usd += usd;
}

const normPath = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const lastSegment = (p: string): string => normPath(p).split("/").filter(Boolean).pop() ?? p;

function top<T extends { usd: number }>(rows: Iterable<T>): T[] {
  return [...rows].sort((a, b) => b.usd - a.usd).slice(0, TOP);
}

export interface BuildUsageInput {
  snap: UsageSnapshot;
  latest: ReadonlyMap<string, Latest>;
  now: number;
  projectKeys: readonly string[];
  detectedPlanKinds?: Record<string, "subscription" | "budget" | undefined>;
}

/** The `agents.usage` topic object. Costs are USD, computed at read time and multiplied by the day's calibration factor. */
export function buildUsage(db: Db, input: BuildUsageInput): UsageObject {
  const { snap, latest, now, projectKeys } = input;
  const cals = calibrationsOf(snap);
  const others = otherUsageOf(snap);
  const today = dayOf(now);
  const yesterday = addDays(today, -1);
  const from7 = addDays(today, -6);
  const from30 = addDays(today, -29);
  const monthStart = `${today.slice(0, 8)}01`;
  const keys = [...projectKeys].sort((a, b) => normPath(b).length - normPath(a).length);
  const groupOf = (path: string): { key: string; label: string } => {
    const hit = path ? keys.find((k) => inProject(path, k)) : undefined;
    return hit !== undefined ? { key: hit, label: lastSegment(hit) } : { key: path, label: path ? lastSegment(path) : "" };
  };

  const rows = db.all<DayRow>(
    "SELECT account, day, project, model, input, output, cache_write_5m, cache_write_1h, cache_read FROM usage_day WHERE day >= ?",
    [monthStart < from30 ? monthStart : from30],
  );
  const totals = { today: emptyTotals(), last7: emptyTotals(), last30: emptyTotals() };
  const perAccount = new Map<string, { today: Totals; last7: Totals; last30: Totals }>();
  const daily = new Map<string, number>();
  for (let i = 0; i < 30; i++) daily.set(addDays(from30, i), 0);
  const byModel = new Map<string, { model: string; usd: number }>();
  const byProject = new Map<string, { key: string; label: string; usd: number }>();
  const accountCost: Record<string, { today: number; yesterday: number }> = {};
  const spend = { day: 0, month: 0, byProject: {} as Record<string, { day: number; month: number }> };
  for (const k of projectKeys) spend.byProject[k] = { day: 0, month: 0 };
  const unpricedModels = new Set<string>();
  let unpricedTokens = 0;

  for (const r of rows) {
    const usd0 = messageUsd({ model: r.model, input: r.input, output: r.output, cache_write_5m: r.cache_write_5m, cache_write_1h: r.cache_write_1h, cache_read: r.cache_read }, r.day);
    const inWindow = r.day >= from30;
    if (usd0 === undefined) {
      if (inWindow) {
        unpricedTokens += r.input + r.output + r.cache_write_5m + r.cache_write_1h + r.cache_read;
        unpricedModels.add(r.model || "(unknown)");
      }
      continue;
    }
    const usd = usd0 * factorFor(cals, r.account, r.day);
    const acc = perAccount.get(r.account) ?? { today: emptyTotals(), last7: emptyTotals(), last30: emptyTotals() };
    perAccount.set(r.account, acc);
    const grp = groupOf(r.project);
    if (r.day >= monthStart) {
      spend.month += usd;
      if (r.day === today) spend.day += usd;
      const slot = spend.byProject[grp.key];
      if (slot) {
        slot.month += usd;
        if (r.day === today) slot.day += usd;
      }
    }
    if (r.day === today || r.day === yesterday) {
      const c = (accountCost[r.account] ??= { today: 0, yesterday: 0 });
      if (r.day === today) c.today += usd;
      else c.yesterday += usd;
    }
    if (!inWindow) continue;
    add(totals.last30, r, usd);
    add(acc.last30, r, usd);
    if (r.day >= from7) {
      add(totals.last7, r, usd);
      add(acc.last7, r, usd);
    }
    if (r.day === today) {
      add(totals.today, r, usd);
      add(acc.today, r, usd);
    }
    daily.set(r.day, (daily.get(r.day) ?? 0) + usd);
    const m = byModel.get(r.model) ?? { model: r.model, usd: 0 };
    m.usd += usd;
    byModel.set(r.model, m);
    const p = byProject.get(grp.key) ?? { ...grp, usd: 0 };
    p.usd += usd;
    byProject.set(grp.key, p);
  }

  const sessionRows = db.all<{ account: string; session: string; project: string | null; model: string | null; day: string } & Omit<DayRow, "account" | "day" | "project" | "model">>(
    `SELECT account, session, MAX(project) AS project, model, strftime('%Y-%m-%d', ts / 1000, 'unixepoch', 'localtime') AS day,
       SUM(input) AS input, SUM(output) AS output, SUM(cache_write_5m) AS cache_write_5m, SUM(cache_write_1h) AS cache_write_1h, SUM(cache_read) AS cache_read
     FROM usage_message WHERE ts >= ? GROUP BY account, session, model, day`,
    [dayStart(from30) ?? 0],
  );
  const sessions = new Map<string, { account: string; session: string; project: string; usd: number }>();
  for (const r of sessionRows) {
    const usd0 = messageUsd(r, r.day);
    if (usd0 === undefined) continue;
    const key = `${r.account}\u0000${r.session}`;
    const s = sessions.get(key) ?? { account: r.account, session: r.session, project: r.project ?? "", usd: 0 };
    s.usd += usd0 * factorFor(cals, r.account, r.day);
    sessions.set(key, s);
  }

  const burnRows = db.all<{ account: string; model: string | null; day: string } & Omit<DayRow, "account" | "day" | "project" | "model">>(
    `SELECT account, model, strftime('%Y-%m-%d', ts / 1000, 'unixepoch', 'localtime') AS day,
       SUM(input) AS input, SUM(output) AS output, SUM(cache_write_5m) AS cache_write_5m, SUM(cache_write_1h) AS cache_write_1h, SUM(cache_read) AS cache_read
     FROM usage_message WHERE ts >= ? AND ts <= ? GROUP BY account, model, day`,
    [now - BURN_HOURS * 3_600_000, now],
  );
  let burn = 0;
  for (const r of burnRows) burn += (messageUsd(r, r.day) ?? 0) * factorFor(cals, r.account, r.day);

  const limits = rateLimits(db, snap, now);
  const accounts: AccountUsage[] = snap.accounts.map((a) => {
    let l: Latest | undefined;
    for (const x of latest.values()) if (x.account === a.id && (!l || x.ts > l.ts)) l = x;
    const sess = l ? db.get<{ cache_state: string | null }>("SELECT cache_state FROM session WHERE id = ? AND account = ?", [l.claudeSessionId, a.id]) : undefined;
    const detected = input.detectedPlanKinds?.[a.id] ?? null;
    return {
      id: a.id,
      label: a.label,
      planKind: snap.planKinds[a.id] ?? detected ?? "subscription",
      detectedPlanKind: detected,
      limits: limits[a.id] ?? {},
      latest: l
        ? {
            model: l.model,
            effort: l.effort,
            version: l.version,
            contextPercent: l.contextPercent,
            startupContextPercent: l.startupContextPercent,
            cacheState: parseJson(sess?.cache_state ?? null),
            ageMs: Math.max(0, now - l.ts),
          }
        : null,
      summary: perAccount.get(a.id) ?? { today: emptyTotals(), last7: emptyTotals(), last30: emptyTotals() },
    };
  });

  const fb = snap.fallbackRate;
  const rate = snap.currency === "USD" ? 1 : (rateFor(db, `USD/${snap.currency}`, today, fb) ?? null);
  const ctx: SpendContext = { db, cals, others, currency: snap.currency, fallbackRate: fb };

  return {
    display: { currency: snap.currency, rate, noRate: rate === null },
    accounts,
    totals,
    daily: [...daily].map(([day, usd]) => ({ day, usd })),
    burnPerHour: burn / BURN_HOURS,
    top: {
      sessions: top(sessions.values()),
      projects: top(byProject.values()),
      models: top(byModel.values()).map((m) => ({ model: m.model || "(unknown)", usd: m.usd })),
    },
    spend,
    accountCost,
    budgets: budgetViews(ctx, budgetsOf(snap), now),
    calibration: cals,
    otherUsage: others,
    unpriced: { tokens: unpricedTokens, models: [...unpricedModels].sort() },
  };
}

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
