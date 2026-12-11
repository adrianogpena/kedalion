export const MIN_INTERVAL_MS = 60_000;
export const MAX_BACKOFF_MS = 15 * 60_000;
export const UNCHANGED_STEP = 1.5;
export const UNCHANGED_MAX = 4;

/** `max(minIntervalMs (default 60 s), ttl, nextRefreshMs)`. */
export const baseInterval = (ttl: number | undefined, nextRefreshMs?: number, minIntervalMs: number = MIN_INTERVAL_MS): number =>
  Math.max(minIntervalMs, ttl ?? 0, nextRefreshMs ?? 0);

/** Interval after `unchanged` automatic refreshes in a row whose data equaled the previous: x1.5 each, up to x4. */
export const unchangedInterval = (base: number, unchanged: number): number =>
  Math.round(base * Math.min(UNCHANGED_MAX, UNCHANGED_STEP ** unchanged));

/** Wait after the `failures`th failed fetch in a row: doubles each time up to `max(15 min, ttl)`, and at least `retryAfterMs`. */
export function failureDelay(base: number, failures: number, ttl: number | undefined, retryAfterMs?: number): number {
  const cap = Math.max(MAX_BACKOFF_MS, ttl ?? 0);
  const doubled = Math.min(base * 2 ** Math.max(1, failures), cap);
  const wait = Math.max(base, doubled);
  return typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) ? Math.max(wait, retryAfterMs) : wait;
}
