/** What a source's `fetch` gets besides its config. */
export interface FetchContext<D = unknown> {
  signal: AbortSignal;
  /** Pushes data of a part of the answer (for example one cluster of Pods) before `fetch` resolves; not cached. */
  partial(data: D): void;
  now(): number;
}

export interface Source<C = unknown, D = unknown> {
  /** `^[a-z0-9-]+$`. */
  id: string;
  /** Poll interval in ms while subscribed; none = the timer never fires. */
  ttl?: number;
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
  if (source.ttl !== undefined && !(source.ttl > 0)) throw new Error(`Source ${source.id} has an invalid ttl`);
  return source;
}
