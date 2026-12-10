import type { Db } from "@kedalion/core";

export const FX_DAYS = 30;

const dayBounds = (at: number): [number, number] => {
  const d = new Date(at);
  return [new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()];
};

/** Topic of the `fx` collector source for `USD` to `quote` (JSON form of `ctx.subscribe`, no apiKey). */
export const fxTopic = (quote: string): string => `fx:${JSON.stringify({ base: "USD", quote, days: FX_DAYS })}`;

/**
 * Stores one rate in `fx_updates` (live = 1 for a fetched rate) and prunes the day just written to one rate per (pair, local day),
 * the last. A repeat of the day's latest value is not written again.
 */
export function storeRate(db: Db, pair: string, at: number, value: number, live: boolean): boolean {
  if (!Number.isFinite(value) || value <= 0) return false;
  const [from, to] = dayBounds(at);
  const last = db.get<{ value: number }>("SELECT value FROM fx_updates WHERE pair = ? AND at >= ? AND at < ? ORDER BY at DESC LIMIT 1", [pair, from, to]);
  if (last && last.value === value) return false;
  db.transaction(() => {
    db.run("INSERT OR REPLACE INTO fx_updates (pair, at, value, live) VALUES (?, ?, ?, ?)", [pair, at, value, live ? 1 : 0]);
    db.run(
      "DELETE FROM fx_updates WHERE pair = ? AND at >= ? AND at < ? AND at < (SELECT MAX(at) FROM fx_updates WHERE pair = ? AND at >= ? AND at < ?)",
      [pair, from, to, pair, from, to],
    );
  });
  return true;
}

export interface FxSyncDeps {
  db: Db;
  subscribe(topic: string, listener: (data: unknown) => void): () => void;
  /** Currencies in use: `usage.currency`, budget and other-usage currencies. */
  currencies(): string[];
  now(): number;
  /** Called after a rate was stored (the usage object changes). */
  onRate?(): void;
}

/**
 * agents.md § Usage (FX): one subscription to the `fx` source per non-USD currency, resubscribed when the set changes.
 * `sync()` is safe to call often; a subscribe that throws (collectors not started yet) is retried by the next call.
 */
export function createFxSync(deps: FxSyncDeps): { sync(): void; active(): string[]; stop(): void } {
  const subs = new Map<string, () => void>();

  const listen = (quote: string) => (data: unknown) => {
    const d = data as { quote?: unknown; values?: unknown; live?: unknown } | null;
    if (!d || typeof d !== "object" || !Array.isArray(d.values) || d.values.length === 0) return;
    const value = d.values[d.values.length - 1];
    if (typeof value !== "number") return;
    const pair = `USD/${typeof d.quote === "string" && d.quote ? d.quote : quote}`;
    if (storeRate(deps.db, pair, deps.now(), value, d.live === true)) deps.onRate?.();
  };

  return {
    sync() {
      const want = new Set(deps.currencies().map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{3}$/.test(c) && c !== "USD"));
      for (const [quote, off] of [...subs]) {
        if (want.has(quote)) continue;
        off();
        subs.delete(quote);
      }
      for (const quote of want) {
        if (subs.has(quote)) continue;
        try {
          subs.set(quote, deps.subscribe(fxTopic(quote), listen(quote)));
        } catch {
          // not ready yet: the next sync retries
        }
      }
    },
    active: () => [...subs.keys()].sort(),
    stop() {
      for (const off of subs.values()) off();
      subs.clear();
    },
  };
}
