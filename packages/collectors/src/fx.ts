import type { Db } from "@kedalion/core";
import { pairKey, recordFx } from "./fx-history";
import { defineSource, RateLimited, type Source } from "./source";

export interface FxConfig {
  base: string;
  quote: string;
  /** Extra pairs `BASE>QUOTE`, space separated. */
  track: string;
  days: 7 | 30 | 90;
  /** A literal key, or a vault reference resolved at fetch. */
  apiKey?: string | { $vault: string };
}

export interface FxSeries {
  base: string;
  quote: string;
  /** `YYYY-MM-DD` per value. */
  dates: string[];
  /** The quote per base unit, oldest first. */
  values: number[];
  /** Set when the series comes from the live provider instead of the daily reference. */
  live?: boolean;
}

export interface FxData extends FxSeries {
  /** The `track` pairs, in order; a pair that failed is left out. */
  tracked: FxSeries[];
  /** 60 min without an API key (the source polls every 5 min with one). */
  nextRefreshMs?: number;
}

export interface FxSummary {
  value: number;
  change: number;
  percent: number;
}

export const FX_DAILY_DEFAULT = "https://api.frankfurter.app";
export const FX_LIVE_DEFAULT = "https://api.twelvedata.com";
const POLL_WITH_KEY_MS = 5 * 60_000;
const POLL_WITHOUT_KEY_MS = 60 * 60_000;

/** The `YYYY-MM-DD` of `days` days before `now`, in UTC. */
export const startDate = (now: number, days: number): string => new Date(now - days * 86_400_000).toISOString().slice(0, 10);

export const currencyCode = (value: unknown, fallback: string): string => {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(code) ? code : fallback;
};

/** The `BASE>QUOTE` pairs of a list like `USD>EUR, GBP>BRL` (also `/` or `-`), without invalid or repeated ones and without `skip`. */
export function parseTrack(value: string | undefined, skip: string): { base: string; quote: string }[] {
  const seen = new Set([skip]);
  const out: { base: string; quote: string }[] = [];
  for (const part of (value ?? "").split(/[,;\s]+/)) {
    const m = /^([A-Za-z]{3})[>/-]([A-Za-z]{3})$/.exec(part);
    if (!m) continue;
    const base = m[1]!.toUpperCase();
    const quote = m[2]!.toUpperCase();
    const key = `${base}>${quote}`;
    if (base === quote || seen.has(key)) continue;
    seen.add(key);
    out.push({ base, quote });
  }
  return out;
}

/** The rates of a Frankfurter time series (`{ rates: { date: { QUOTE: n } } }`), oldest first. */
export function mapSeries(raw: any, base: string, quote: string): FxSeries {
  const rates: Record<string, Record<string, unknown>> = raw?.rates && typeof raw.rates === "object" ? raw.rates : {};
  const dates: string[] = [];
  const values: number[] = [];
  for (const date of Object.keys(rates).sort()) {
    const v = rates[date]?.[quote];
    if (typeof v === "number" && Number.isFinite(v)) {
      dates.push(date);
      values.push(v);
    }
  }
  return { base, quote, dates, values };
}

/** The rates of a Twelve Data `time_series` response (`{ values: [{ datetime, close }] }`, newest first), oldest first. */
export function mapTwelveData(raw: any, base: string, quote: string): FxSeries {
  const rows: any[] = Array.isArray(raw?.values) ? raw.values : [];
  const points: { date: string; value: number }[] = [];
  for (const row of rows) {
    const value = Number(row?.close);
    if (typeof row?.datetime === "string" && Number.isFinite(value)) points.push({ date: row.datetime.slice(0, 10), value });
  }
  points.sort((a, b) => a.date.localeCompare(b.date));
  return { base, quote, dates: points.map((p) => p.date), values: points.map((p) => p.value), live: true };
}

/** Latest value and the change vs. the first day; undefined without data. */
export function summarize(values: readonly number[]): FxSummary | undefined {
  if (values.length === 0) return undefined;
  const value = values[values.length - 1]!;
  const first = values[0]!;
  const change = value - first;
  return { value, change, percent: first ? (change / first) * 100 : 0 };
}

export interface FxDeps {
  /** Set at module start; without it no history is written. */
  db?: Db;
  endpoints(): { daily: string; live: string };
  fetch: typeof fetch;
  now(): number;
  /** Resolves a vault reference of `apiKey`; set at module start. */
  secret?: (ref: string) => Promise<string | undefined>;
}

export const fxDeps: FxDeps = {
  endpoints: () => ({ daily: FX_DAILY_DEFAULT, live: FX_LIVE_DEFAULT }),
  fetch: ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => fetch(input, init)) as typeof fetch,
  now: () => Date.now(),
};

/** `dashboard.endpoints.fxDaily|fxLive` from the config value; defaults when the group is absent. */
export function endpointsOf(config: unknown): { daily: string; live: string } {
  const ep = (config as { dashboard?: { endpoints?: Record<string, unknown> } } | undefined)?.dashboard?.endpoints;
  const url = (v: unknown, d: string) => (typeof v === "string" && /^https?:\/\//.test(v) ? v.replace(/\/+$/, "") : d);
  return { daily: url(ep?.fxDaily, FX_DAILY_DEFAULT), live: url(ep?.fxLive, FX_LIVE_DEFAULT) };
}

export function cleanFxConfig(raw: unknown): FxConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const base = currencyCode(r.base, "USD");
  const quote = currencyCode(r.quote, "");
  const trackRaw = typeof r.track === "string" ? r.track.slice(0, 120) : "";
  const track = parseTrack(trackRaw, `${base}>${quote}`)
    .map((p) => `${p.base}>${p.quote}`)
    .join(" ");
  const days = r.days === 7 || r.days === 90 ? r.days : 30;
  const ref = r.apiKey && typeof r.apiKey === "object" ? (r.apiKey as Record<string, unknown>).$vault : undefined;
  if (typeof ref === "string" && /^[\w.:-]{1,200}$/.test(ref)) return { base, quote, track, days, apiKey: { $vault: ref } };
  const apiKey = typeof r.apiKey === "string" ? r.apiKey.trim().slice(0, 64) : "";
  return { base, quote, track, days, ...(apiKey ? { apiKey } : {}) };
}

/** The key of a config: a literal, or the vault value of a reference (missing = no key). */
async function resolveKey(apiKey: FxConfig["apiKey"]): Promise<string | undefined> {
  if (typeof apiKey === "string") return apiKey || undefined;
  if (!apiKey) return undefined;
  try {
    return (await fxDeps.secret?.(apiKey.$vault)) || undefined;
  } catch {
    return undefined;
  }
}

const failure = (res: Response) =>
  res.status === 429
    ? new RateLimited(`HTTP 429`, Math.max(0, Number(res.headers.get("retry-after")) * 1000 || 60_000))
    : new Error(`HTTP ${res.status}`);

async function loadSeries(config: FxConfig, apiKey: string | undefined, base: string, quote: string, signal: AbortSignal): Promise<FxSeries> {
  if (base === quote) return { base, quote, dates: [], values: [] };
  const ep = fxDeps.endpoints();
  if (apiKey) {
    try {
      const url = `${ep.live}/time_series?symbol=${base}/${quote}&interval=1day&outputsize=${config.days + 1}`;
      const res = await fxDeps.fetch(url, { signal, headers: { authorization: `apikey ${apiKey}` } });
      if (res.ok) {
        const raw: any = await res.json();
        if (raw?.status !== "error") {
          const live = mapTwelveData(raw, base, quote);
          if (live.values.length > 0) return live;
        }
      }
    } catch {
      if (signal.aborted) throw new Error("aborted");
    }
  }
  const res = await fxDeps.fetch(`${ep.daily}/${startDate(fxDeps.now(), config.days)}..?from=${base}&to=${quote}`, { signal, headers: { "user-agent": "Kedalion" } });
  if (!res.ok) throw failure(res);
  return mapSeries(await res.json(), base, quote);
}

export const fxSource: Source<FxConfig, FxData> = defineSource<FxConfig, FxData>({
  id: "fx",
  ttl: POLL_WITH_KEY_MS,
  clean: cleanFxConfig,
  async fetch(config, { signal }) {
    const apiKey = await resolveKey(config.apiKey);
    if (!config.quote) return { base: config.base, quote: "", dates: [], values: [], tracked: [], nextRefreshMs: apiKey ? undefined : POLL_WITHOUT_KEY_MS };
    const main = await loadSeries(config, apiKey, config.base, config.quote, signal);
    const tracked: FxSeries[] = [];
    for (const p of parseTrack(config.track, pairKey(config.base, config.quote).replace("/", ">"))) {
      try {
        tracked.push(await loadSeries(config, apiKey, p.base, p.quote, signal));
      } catch {
        if (signal.aborted) throw new Error("aborted");
      }
    }
    const data: FxData = { ...main, tracked };
    if (!apiKey) data.nextRefreshMs = POLL_WITHOUT_KEY_MS;
    if (fxDeps.db) {
      const at = fxDeps.now();
      for (const s of [main, ...tracked]) {
        const last = s.values[s.values.length - 1];
        if (last !== undefined) recordFx(fxDeps.db, pairKey(s.base, s.quote), at, last, s.live === true);
      }
    }
    return data;
  },
});
