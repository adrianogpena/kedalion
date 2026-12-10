import type { Db } from "@kedalion/core";
import { createCache } from "./cache";
import { sourceKey } from "./key";

export const DAY_MS = 86_400_000;

export const pairKey = (base: string, quote: string) => `${base}/${quote}`;

const tableChecked = new WeakMap<Db, boolean>();

/** True when `fx_updates` exists (the agents migration creates it); checked once per database. */
export function hasFxTable(db: Db): boolean {
  let ok = tableChecked.get(db);
  if (ok === undefined) {
    ok = db.get("select 1 as x from sqlite_master where type = 'table' and name = 'fx_updates'") !== undefined;
    tableChecked.set(db, ok);
  }
  return ok;
}

/** `[start, end)` of the local calendar day of `at`. */
export function localDay(at: number): [number, number] {
  const d = new Date(at);
  return [new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()];
}

/** `YYYY-MM-DD` of the local day of `at`. */
export function localDate(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Appends one rate and prunes the day just written: one rate per (pair, local day), the last; a day's last sample is never dropped. */
export function recordFx(db: Db, pair: string, at: number, value: number, live: boolean): void {
  if (!hasFxTable(db) || !Number.isFinite(value)) return;
  const [from, to] = localDay(at);
  db.transaction(() => {
    db.run("insert or replace into fx_updates (pair, at, value, live) values (?, ?, ?, ?)", [pair, at, value, live ? 1 : 0]);
    db.run(
      "delete from fx_updates where pair = ? and at >= ? and at < ? and at < (select max(at) from fx_updates where pair = ? and at >= ? and at < ?)",
      [pair, from, to, pair, from, to],
    );
  });
}

export interface FxUpdate {
  /** ISO time of the fetch. */
  at: string;
  value: number;
  /** Change vs. the first day of the period. */
  change: number;
  percent: number;
  live?: boolean;
}

export interface FxHistory {
  updates: FxUpdate[];
  dates: string[];
  values: number[];
}

interface Row {
  at: number;
  value: number;
  live: number;
}

/**
 * The updates of the config's pair within its `days`, oldest first, with change and percent against the first day
 * of the period; `dates` and `values` are the last fetched series (from the collector cache), else one value per day of the updates.
 */
export function fxHistory(db: Db, config: { base: string; quote: string; days: number }, now: number = Date.now()): FxHistory {
  if (!hasFxTable(db) || !config.quote) return { updates: [], dates: [], values: [] };
  const rows = db.all<Row>("select at, value, live from fx_updates where pair = ? and at >= ? order by at", [
    pairKey(config.base, config.quote),
    now - config.days * DAY_MS,
  ]);
  const cached = createCache(db).read(sourceKey("fx", config))?.data as { dates?: unknown; values?: unknown } | undefined;
  const series =
    cached && Array.isArray(cached.dates) && Array.isArray(cached.values) && cached.dates.length === cached.values.length && cached.values.length > 0
      ? { dates: cached.dates as string[], values: cached.values as number[] }
      : { dates: rows.map((r) => localDate(r.at)), values: rows.map((r) => r.value) };
  const first = series.values[0];
  return {
    updates: rows.map((r) => {
      const change = first === undefined ? 0 : r.value - first;
      const u: FxUpdate = { at: new Date(r.at).toISOString(), value: r.value, change, percent: first ? (change / first) * 100 : 0 };
      if (r.live) u.live = true;
      return u;
    }),
    dates: series.dates,
    values: series.values,
  };
}
