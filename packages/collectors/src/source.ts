/** What a source's `fetch` gets besides its config. */
export interface FetchContext<D = unknown> {
  signal: AbortSignal;
  /** Pushes data of a part of the answer (for example one cluster of Pods) before `fetch` resolves; not cached. */
  partial(data: D): void;
  now(): number;
  /** The source key of this fetch. */
  key: string;
  /** True for a refresh, requestRefresh or resume; false for a timer or first fetch. */
  manual: boolean;
  /** The data is delivered and cached, but the next poll waits at least `ms` (like Retry-After). */
  hold(ms: number): void;
}

export interface Source<C = unknown, D = unknown> {
  /** `^[a-z0-9-]+$`. */
  id: string;
  /** Poll interval in ms while subscribed (or a function of the config and the last data); none = the timer never fires. */
  ttl?: number | ((config: C, data: D | undefined) => number | undefined);
  /** Floor of the poll interval in ms (default 60 000). */
  minIntervalMs?: number;
  /** Stretch the interval x1.5 up to x4 while the data stays equal (default false). */
  unchangedBackoff?: boolean;
  /** Cleans a raw config: unknown keys dropped, bad values to defaults; never throws. */
  clean(raw: unknown): C;
  fetch(config: C, fc: FetchContext<D>): Promise<D>;
}

/** A failed fetch that asks the collector to wait `retryAfterMs` before the next try. */
export class RateLimited extends Error {
  override name = "RateLimited";
  readonly retryAfterMs: number;
  constructor(message: string, retryAfterMs: number) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

export const SOURCE_ID = /^[a-z0-9-]+$/;

/** Checks the id and returns the source unchanged (for the type inference). */
export function defineSource<C, D>(source: Source<C, D>): Source<C, D> {
  if (!SOURCE_ID.test(source.id)) throw new Error(`Invalid or duplicate dashboard source id: ${source.id}`);
  if (typeof source.ttl === "number" && !(source.ttl > 0)) throw new Error(`Source ${source.id} has an invalid ttl`);
  return source;
}
