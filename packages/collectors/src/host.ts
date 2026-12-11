import { AppError } from "@kedalion/contract";
import type { Db } from "@kedalion/core";
import { baseInterval, failureDelay, unchangedInterval } from "./backoff";
import { createCache, type Cache } from "./cache";
import { sourceKey, stableJson } from "./key";
import { RateLimited, type Source } from "./source";

export const collectorTopicName = (key: string) => `collector.${key}`;
export const collectorStateTopicName = (key: string) => `collectorState.${key}`;

export type CollectorState = { ok: true; fetchedAt: number } | { ok: false; error: { code: string; message: string }; fetchedAt: number | null };

const retryAfterOf = (err: unknown): number | undefined => {
  if (err instanceof RateLimited) return err.retryAfterMs;
  const n = err instanceof AppError ? (err.params as { retryAfterMs?: unknown } | undefined)?.retryAfterMs : undefined;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

export interface HostDeps {
  db: Db;
  publish(name: string, data: unknown): void;
  now?: () => number;
  /** Runs `fn` after `ms`; returns the cancel function. */
  setTimer?: (fn: () => void, ms: number) => () => void;
  log?: { warn(message: string): void };
}

/** One item of an aggregate (`<id>:*`) delivery. */
export interface AggregateItem {
  key: string;
  data: unknown;
}

interface Entry {
  key: string;
  source: Source<any, any>;
  config: unknown;
  listeners: Set<(data: unknown) => void>;
  pages: number;
  loaded: boolean;
  hasData: boolean;
  data?: unknown;
  /** When the last fetch ended (or the cached data was fetched). */
  lastAttempt: number;
  /** When the data was last fetched successfully; null without data. */
  fetchedAt: number | null;
  state?: CollectorState;
  failures: number;
  unchanged: number;
  retryAfter?: number;
  retryUntil: number;
  cancelTimer?: () => void;
  inflight?: { controller: AbortController; promise: Promise<void> };
}

const defaultSetTimer = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  (t as { unref?: () => void }).unref?.();
  return () => clearTimeout(t);
};

export type Host = ReturnType<typeof createHost>;

export function createHost(deps: HostDeps) {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? defaultSetTimer;
  const cache: Cache = createCache(deps.db);
  const sources = new Map<string, Source<any, any>>();
  const entries = new Map<string, Entry>();
  const aggregates = new Map<string, Set<(items: AggregateItem[]) => void>>();

  const active = (e: Entry) => e.listeners.size + e.pages;

  const load = (e: Entry) => {
    if (e.loaded) return;
    e.loaded = true;
    const c = cache.read(e.key);
    if (c) {
      e.hasData = true;
      e.data = c.data;
      e.lastAttempt = c.fetchedAt;
      e.fetchedAt = c.fetchedAt;
    }
  };

  const aggregateOf = (sourceId: string): AggregateItem[] => {
    const out: AggregateItem[] = [];
    for (const e of entries.values()) if (e.source.id === sourceId && e.hasData) out.push({ key: e.key, data: e.data });
    return out;
  };

  const emitAggregates = (sourceId: string) => {
    const set = aggregates.get(sourceId);
    if (!set || set.size === 0) return;
    const items = aggregateOf(sourceId);
    for (const l of [...set]) safe(() => l(items));
  };

  const safe = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      deps.log?.warn(`collector listener failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const emit = (e: Entry) => {
    deps.publish(collectorTopicName(e.key), e.data);
    for (const l of [...e.listeners]) safe(() => l(e.data));
    emitAggregates(e.source.id);
  };

  const nextRefreshOf = (data: unknown) => {
    const n = (data as { nextRefreshMs?: unknown } | null)?.nextRefreshMs;
    return typeof n === "number" && Number.isFinite(n) ? n : undefined;
  };

  const ttlOf = (e: Entry): number | undefined => {
    const t = e.source.ttl;
    return typeof t === "function" ? t(e.config, e.hasData ? e.data : undefined) : t;
  };

  const base = (e: Entry, ttl: number | undefined) =>
    baseInterval(ttl, e.hasData ? nextRefreshOf(e.data) : undefined, e.source.minIntervalMs);

  /** Wait after the last attempt; undefined when no timer should run. */
  const delayOf = (e: Entry): number | undefined => {
    const ttl = ttlOf(e);
    if (e.failures > 0) return failureDelay(base(e, ttl), e.failures, ttl, e.retryAfter);
    if (ttl === undefined) return undefined;
    return e.source.unchangedBackoff ? unchangedInterval(base(e, ttl), e.unchanged) : base(e, ttl);
  };

  const setState = (e: Entry, state: CollectorState) => {
    e.state = state;
    deps.publish(collectorStateTopicName(e.key), state);
  };

  const cancel = (e: Entry) => {
    e.cancelTimer?.();
    e.cancelTimer = undefined;
  };

  const arm = (e: Entry) => {
    cancel(e);
    if (active(e) === 0) return;
    const wait = delayOf(e);
    if (wait === undefined) return;
    const ms = Math.max(0, e.lastAttempt + wait - now(), e.retryUntil - now());
    if (ms === 0) {
      void fetchNow(e, false);
      return;
    }
    e.cancelTimer = setTimer(() => {
      e.cancelTimer = undefined;
      void fetchNow(e, false);
    }, ms);
  };

  const fetchNow = (e: Entry, manual: boolean): Promise<void> => {
    if (e.inflight) return e.inflight.promise;
    cancel(e);
    const controller = new AbortController();
    const { signal } = controller;
    let held = 0;
    const run = async () => {
      await null;
      try {
        const data = await e.source.fetch(e.config, {
          signal,
          now,
          key: e.key,
          manual,
          hold(ms) {
            if (typeof ms === "number" && Number.isFinite(ms) && ms > held) held = ms;
          },
          partial(part) {
            if (!signal.aborted) deps.publish(collectorTopicName(e.key), part);
          },
        });
        if (signal.aborted) return;
        const same = e.hasData && stableJson(e.data) === stableJson(data);
        e.inflight = undefined;
        e.unchanged = manual || !same ? 0 : e.unchanged + 1;
        e.failures = 0;
        e.retryAfter = undefined;
        e.hasData = true;
        e.data = data;
        e.lastAttempt = now();
        e.fetchedAt = e.lastAttempt;
        e.retryUntil = held > 0 ? e.lastAttempt + held : 0;
        try {
          cache.write(e.key, data, e.lastAttempt);
        } catch (err) {
          deps.log?.warn(`collector cache write failed for ${e.key}: ${err instanceof Error ? err.message : String(err)}`);
        }
        emit(e);
        setState(e, { ok: true, fetchedAt: e.lastAttempt });
      } catch (err) {
        if (signal.aborted) return;
        e.inflight = undefined;
        e.failures += 1;
        e.lastAttempt = now();
        e.retryAfter = retryAfterOf(err);
        const wait = Math.max(e.retryAfter ?? 0, held);
        e.retryUntil = wait > 0 ? e.lastAttempt + wait : 0;
        deps.log?.warn(`collector ${e.key} failed: ${err instanceof Error ? err.message : String(err)}`);
        setState(e, {
          ok: false,
          error: err instanceof AppError ? { code: err.code, message: err.message } : { code: "internal", message: err instanceof Error ? err.message : String(err) },
          fetchedAt: e.hasData ? e.fetchedAt : null,
        });
      }
      arm(e);
    };
    const promise = run();
    e.inflight = { controller, promise };
    return promise;
  };

  const resetBackoff = (e: Entry) => {
    e.failures = 0;
    e.unchanged = 0;
    e.retryAfter = undefined;
    e.retryUntil = 0;
  };

  const activate = (e: Entry) => {
    load(e);
    if (!e.hasData) void fetchNow(e, false);
    else arm(e);
  };

  const deactivate = (e: Entry) => {
    cancel(e);
    if (e.inflight) {
      e.inflight.controller.abort();
      e.inflight = undefined;
    }
  };

  const changeCount = (e: Entry, before: number) => {
    const after = active(e);
    if (before === 0 && after > 0) activate(e);
    else if (before > 0 && after === 0) deactivate(e);
  };

  const entryOf = (key: string): Entry => {
    const e = entries.get(key);
    if (!e) throw new AppError("notfound", "unknownCollectorKey", `Unknown collector key: ${key}`);
    return e;
  };

  return {
    addSource(source: Source<any, any>) {
      if (sources.has(source.id)) throw new Error(`Invalid or duplicate dashboard source id: ${source.id}`);
      sources.set(source.id, source);
    },
    hasSource: (id: string) => sources.has(id),
    /** Cleans `raw` with the source and keeps the config; the same config always gives the same key. */
    register(sourceId: string, raw?: unknown): string {
      const source = sources.get(sourceId);
      if (!source) throw new AppError("notfound", "unknownSource", `Unknown source: ${sourceId}`);
      const config = source.clean(raw ?? {});
      const key = sourceKey(sourceId, config);
      if (!entries.has(key)) {
        const e: Entry = {
          key,
          source,
          config,
          listeners: new Set(),
          pages: 0,
          loaded: false,
          hasData: false,
          lastAttempt: 0,
          fetchedAt: null,
          failures: 0,
          unchanged: 0,
          retryUntil: 0,
        };
        entries.set(key, e);
        load(e);
        if (e.hasData) emitAggregates(sourceId);
      }
      return key;
    },
    has: (key: string) => entries.has(key),
    /** The data the topic bus sends first for `collector.<key>`. */
    initial(key: string): unknown {
      const e = entries.get(key);
      if (!e) return undefined;
      load(e);
      return e.hasData ? e.data : undefined;
    },
    /** The state the topic bus sends first for `collectorState.<key>`: the last fetch outcome, else ok when cached data exists. */
    state(key: string): CollectorState | undefined {
      const e = entries.get(key);
      if (!e) return undefined;
      load(e);
      return e.state ?? (e.hasData && e.fetchedAt !== null ? { ok: true, fetchedAt: e.fetchedAt } : undefined);
    },
    /** Forgets the data of every matching key (cache row, backoff, state) and refetches the ones with subscribers. */
    async drop(match: (e: { key: string; sourceId: string; config: unknown }) => boolean): Promise<void> {
      const jobs: Promise<void>[] = [];
      for (const e of entries.values()) {
        if (!match({ key: e.key, sourceId: e.source.id, config: e.config })) continue;
        cancel(e);
        if (e.inflight) {
          e.inflight.controller.abort();
          e.inflight = undefined;
        }
        try {
          cache.delete(e.key);
        } catch (err) {
          deps.log?.warn(`collector cache delete failed for ${e.key}: ${err instanceof Error ? err.message : String(err)}`);
        }
        e.loaded = true;
        e.hasData = false;
        e.data = undefined;
        e.fetchedAt = null;
        e.state = undefined;
        e.lastAttempt = 0;
        resetBackoff(e);
        emitAggregates(e.source.id);
        if (active(e) > 0) jobs.push(fetchNow(e, true));
      }
      await Promise.all(jobs);
    },
    /** Gets the cached value at once, then every push; polling runs while at least one subscriber is left. */
    subscribe(key: string, listener: (data: unknown) => void): () => void {
      const e = entryOf(key);
      load(e);
      const before = active(e);
      e.listeners.add(listener);
      if (e.hasData) safe(() => listener(e.data));
      changeCount(e, before);
      return () => {
        const b = active(e);
        if (!e.listeners.delete(listener)) return;
        changeCount(e, b);
      };
    },
    /** `<id>:*`: every registered config's data, live or cached; starts no polling. */
    subscribeAggregate(sourceId: string, listener: (items: AggregateItem[]) => void): () => void {
      let set = aggregates.get(sourceId);
      if (!set) aggregates.set(sourceId, (set = new Set()));
      set.add(listener);
      safe(() => listener(aggregateOf(sourceId)));
      return () => void set.delete(listener);
    },
    /** Page subscribers of `collector.<key>`, from the topic bus `watch`. */
    setPages(key: string, count: number) {
      const e = entries.get(key);
      if (!e) return;
      const before = active(e);
      e.pages = Math.max(0, count);
      changeCount(e, before);
    },
    /** Refetches one key now (a manual refresh: backoff is reset). */
    refresh(key: string): Promise<void> {
      const e = entryOf(key);
      resetBackoff(e);
      return fetchNow(e, true);
    },
    /** Every subscribed key of the source refetches now. */
    requestRefresh(sourceId: string): Promise<void> {
      const jobs: Promise<void>[] = [];
      for (const e of entries.values()) {
        if (e.source.id === sourceId && active(e) > 0) {
          resetBackoff(e);
          jobs.push(fetchNow(e, true));
        }
      }
      return Promise.all(jobs).then(() => undefined);
    },
    /** After the machine slept: drops the backoff and refetches every subscribed key once; an unexpired Retry-After still holds. */
    resume(): Promise<void> {
      const jobs: Promise<void>[] = [];
      for (const e of entries.values()) {
        if (active(e) === 0) continue;
        const hold = e.retryUntil - now();
        e.failures = 0;
        e.unchanged = 0;
        if (hold > 0) {
          cancel(e);
          e.cancelTimer = setTimer(() => {
            e.cancelTimer = undefined;
            e.retryUntil = 0;
            void fetchNow(e, true);
          }, hold);
          continue;
        }
        e.retryAfter = undefined;
        e.retryUntil = 0;
        cancel(e);
        jobs.push(fetchNow(e, true));
      }
      return Promise.all(jobs).then(() => undefined);
    },
    subscribed(sourceId?: string): string[] {
      return [...entries.values()].filter((e) => active(e) > 0 && (sourceId === undefined || e.source.id === sourceId)).map((e) => e.key);
    },
    stop() {
      for (const e of entries.values()) {
        e.listeners.clear();
        e.pages = 0;
        deactivate(e);
      }
    },
  };
}
