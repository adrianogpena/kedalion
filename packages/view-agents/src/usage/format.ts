import type { AccountUsage, AgentSessionView, BudgetView, PlanKind, RateLimit } from "@kedalion/contract/agents";

export type UsageMetric = "context" | "fiveHour" | "sevenDay";
export type Tone = "ok" | "warn" | "crit";
export type Thresholds = Record<UsageMetric, readonly [number, number]>;

export const DEFAULT_THRESHOLDS: Thresholds = {
  context: [20, 50],
  fiveHour: [50, 80],
  sevenDay: [70, 90],
};

/** A limit reading older than this is dimmed; context never is. */
export const STALE_MS = 15 * 60_000;

export const clampPercent = (p: number): number => (Number.isFinite(p) ? Math.max(0, Math.min(100, p)) : 0);
export const shownPercent = (p: number): number => Math.round(clampPercent(p));

/** Thresholds of one metric from its two settings; a pair whose crit is not above warn uses the defaults. */
export function thresholdPair(metric: UsageMetric, warn: unknown, crit: unknown): readonly [number, number] {
  const [dw, dc] = DEFAULT_THRESHOLDS[metric];
  const w = typeof warn === "number" && Number.isFinite(warn) ? warn : dw;
  const c = typeof crit === "number" && Number.isFinite(crit) ? crit : dc;
  return c > w ? [w, c] : [dw, dc];
}

export function tone(metric: UsageMetric, percent: number, thresholds: Thresholds = DEFAULT_THRESHOLDS): Tone {
  const [warn, crit] = thresholds[metric];
  const p = clampPercent(percent);
  return p >= crit ? "crit" : p >= warn ? "warn" : "ok";
}

export function budgetTone(percent: number, warnAt: number, critAt: number): Tone {
  return percent >= critAt ? "crit" : percent >= warnAt ? "warn" : "ok";
}

export const isStale = (ageMs: number | null | undefined): boolean => typeof ageMs === "number" && ageMs > STALE_MS;

/** The window, or undefined once its reset time has passed. */
export const liveLimit = (limit: RateLimit | undefined, now: number): RateLimit | undefined =>
  limit && (limit.resetsAt === null || limit.resetsAt > now) ? limit : undefined;

/** Reset label: 5h shows the time only; 7d prefixes the short weekday. 12 or 24 h as the locale formats it. */
export function resetLabel(resetsAt: number, metric: "fiveHour" | "sevenDay", locale?: string): string {
  const d = new Date(resetsAt);
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(d);
  if (metric === "fiveHour") return time;
  return `${new Intl.DateTimeFormat(locale, { weekday: "short" }).format(d)} ${time}`;
}

/** Short elapsed time: 45s, 12m, 3h, 2d. */
export function shortDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export interface CacheInfo {
  lastRequestAt: number;
  ttlMs: number;
}

export function asCache(v: unknown): CacheInfo | null {
  if (typeof v !== "object" || v === null) return null;
  const c = v as Record<string, unknown>;
  return typeof c.lastRequestAt === "number" && typeof c.ttlMs === "number" ? { lastRequestAt: c.lastRequestAt, ttlMs: c.ttlMs } : null;
}

/** While warm, whole minutes left (rounded up); once expired, the time since the last request. */
export function cacheState(cache: CacheInfo, now: number): { warm: true; minutesLeft: number } | { warm: false; since: string } {
  const left = cache.lastRequestAt + cache.ttlMs - now;
  if (left > 0) return { warm: true, minutesLeft: Math.ceil(left / 60_000) };
  return { warm: false, since: shortDuration(now - cache.lastRequestAt) };
}

/** Token count as `1M`, `400k`, `1.5M`. */
export function windowLabel(tokens: number): string {
  if (tokens >= 1e6) return `${+(tokens / 1e6).toFixed(1)}M`;
  return `${Math.round(tokens / 1e3)}k`;
}

/** `claude-sonnet-5-5` -> `Sonnet 5.5`, `claude-3-5-sonnet-20241022` -> `Sonnet 3.5`, a `[1m]` suffix -> ` 1M`; other ids unchanged. */
export function modelName(model: string): string {
  const id = model.toLowerCase();
  const big = /\[1m\]/.test(id) ? " 1M" : "";
  const fam = "(opus|sonnet|haiku|fable)";
  const ver = (a: string, b?: string): string => (b ? `${a}.${b}` : a);
  const cap = (f: string): string => f.charAt(0).toUpperCase() + f.slice(1);
  const nw = id.match(new RegExp(`claude-${fam}-(\\d+)(?:-(\\d{1,2}))?(?:-\\d{8})?(?![\\d])`));
  if (nw) return `${cap(nw[1]!)} ${ver(nw[2]!, nw[3])}${big}`;
  const old = id.match(new RegExp(`claude-(\\d+)(?:-(\\d{1,2}))?-${fam}`));
  if (old) return `${cap(old[3]!)} ${ver(old[1]!, old[2])}${big}`;
  return model;
}

export function modelLine(model: string | null | undefined, effort: string | null | undefined): string | undefined {
  if (!model) return undefined;
  const name = modelName(model);
  return effort ? `${name} · ${effort}` : name;
}

/** Money as `<symbol>1,234.50`: under half a cent shows `<<symbol>0.01`, undefined an em dash, negative clamps to 0. */
export function money(amount: number | null | undefined, currency = "USD"): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return "—";
  const sym = symbolOf(currency);
  if (amount > 0 && amount < 0.005) return `<${sym}0.01`;
  return `${sym}${Math.max(0, amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function symbolOf(currency: string): string {
  try {
    const part = new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((p) => p.type === "currency");
    return part?.value ?? currency;
  } catch {
    return currency;
  }
}

/** Today vs yesterday: undefined without both; flat when under half a cent apart; no percent when yesterday is 0.005 or less. */
export function costTrend(today: number | undefined, yesterday: number | undefined): { dir: "up" | "down" | "flat"; pct?: number } | undefined {
  if (today === undefined || yesterday === undefined) return undefined;
  const diff = today - yesterday;
  if (Math.abs(diff) < 0.005) return { dir: "flat" };
  const dir = diff > 0 ? "up" : "down";
  return yesterday > 0.005 ? { dir, pct: Math.round((Math.abs(diff) / yesterday) * 100) } : { dir };
}

export function periodWord(period: BudgetView["period"]): string {
  return period === "day" ? "day" : period === "week" ? "week" : "month";
}

const PERIOD_RANK = { day: 0, week: 1, month: 2 } as const;

/** The card's budget: highest percent among the account's and the all-accounts budgets (project budgets excluded); ties: the account's, then the shorter period. */
export function pickBudget(budgets: readonly BudgetView[], account: string): BudgetView | undefined {
  const own = budgets.filter((b) => b.project === null && (b.account === account || b.account === "") && typeof b.percent === "number");
  return own.sort((a, b) => {
    const dp = (b.percent ?? 0) - (a.percent ?? 0);
    if (dp !== 0) return dp;
    const da = Number(b.account === account) - Number(a.account === account);
    if (da !== 0) return da;
    return PERIOD_RANK[a.period] - PERIOD_RANK[b.period];
  })[0];
}

/** The account shown: the selected session's, else the active, else the freshest with data (lowest statusline age). */
export function pickAccount(accounts: readonly AccountUsage[], sessionAccount: string | undefined, activeAccount: string | undefined): AccountUsage | undefined {
  const byId = (id: string | undefined) => (id ? accounts.find((a) => a.id === id) : undefined);
  const fresh = [...accounts].sort((a, b) => (a.latest?.ageMs ?? Infinity) - (b.latest?.ageMs ?? Infinity))[0];
  return byId(sessionAccount) ?? byId(activeAccount) ?? fresh;
}

export const hasPlan = (kind: PlanKind, part: "subscription" | "budget"): boolean => kind === "both" || kind === part;

export interface CompactInput {
  kind: PlanKind;
  context?: number | null;
  fiveHour?: number;
  sevenDay?: number;
  budget?: { period: string; percent: number };
  today?: string;
}

/** The compact line: cost first, then ctx, 5h, 7d, the budget part; "" when there is nothing. */
export function compactParts(i: CompactInput): string[] {
  const out: string[] = [];
  if (i.today !== undefined) out.push(`today ${i.today}`);
  if (typeof i.context === "number") out.push(`ctx ${shownPercent(i.context)}%`);
  if (hasPlan(i.kind, "subscription")) {
    if (i.fiveHour !== undefined) out.push(`5h ${shownPercent(i.fiveHour)}%`);
    if (i.sevenDay !== undefined) out.push(`7d ${shownPercent(i.sevenDay)}%`);
  }
  if (hasPlan(i.kind, "budget") && i.budget) out.push(`${i.budget.period} ${shownPercent(i.budget.percent)}%`);
  return out;
}

export function sessionOf(sessions: readonly AgentSessionView[], id: string | undefined): AgentSessionView | undefined {
  return id ? sessions.find((s) => s.id === id) : undefined;
}
