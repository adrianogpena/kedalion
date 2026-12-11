import { createHash } from "node:crypto";
import { sourceError, sourceFetch } from "../base/errors";
import type { ResolvedConnection, SourceCtx } from "../types";

/** The GraphQL endpoint of a REST base URL: `https://<host>/api/v3` -> `https://<host>/api/graphql`, else `<base>/graphql`. */
export function graphqlUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return /\/api\/v3$/.test(base) ? base.replace(/\/api\/v3$/, "/api/graphql") : `${base}/graphql`;
}

export const GRAPHQL_TTL_MS = 30_000;
export const MAX_ENTRIES = 200;

const credentialId = (conn: ResolvedConnection): string => `${conn.user ?? ""}:${createHash("sha256").update(conn.token).digest("hex")}`;

interface Shared {
  promise: Promise<unknown>;
  controller: AbortController;
  waiters: number;
  expires: number;
  done: boolean;
}

const shared = new Map<string, Shared>();

function evict(now: number): void {
  for (const [k, v] of shared) if (v.done && v.expires <= now) shared.delete(k);
  while (shared.size >= MAX_ENTRIES) {
    const oldest = shared.keys().next().value;
    if (oldest === undefined) break;
    shared.delete(oldest);
  }
}

/** Rejects with the signal's reason as soon as `signal` aborts, without touching `promise`. */
function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** One request per `key` while pending and for `ttl` after success; failures are not kept. A caller's abort only rejects that caller; the request stops when every waiter has aborted. */
export function sharedCall<T>(
  key: string,
  run: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
  now: () => number = Date.now,
  ttl = GRAPHQL_TTL_MS,
): Promise<T> {
  const at = now();
  let entry = shared.get(key);
  if (entry && entry.done && entry.expires <= at) {
    shared.delete(key);
    entry = undefined;
  }
  if (!entry) {
    evict(at);
    const controller = new AbortController();
    const created: Shared = { promise: Promise.resolve(), controller, waiters: 0, expires: 0, done: false };
    created.promise = run(controller.signal).then(
      (v) => {
        created.done = true;
        created.expires = now() + ttl;
        return v;
      },
      (e) => {
        if (shared.get(key) === created) shared.delete(key);
        throw e;
      },
    );
    created.promise.catch(() => {});
    shared.set(key, created);
    entry = created;
  }
  const e = entry;
  if (e.done) return untilAborted(e.promise as Promise<T>, signal);
  e.waiters++;
  const release = () => {
    if (--e.waiters === 0 && !e.done) {
      e.controller.abort();
      if (shared.get(key) === e) shared.delete(key);
    }
  };
  const result = untilAborted(e.promise as Promise<T>, signal);
  result.then(release, release);
  return result;
}

async function graphqlOnce<T>(ctx: SourceCtx, conn: ResolvedConnection, query: string, vars: Record<string, unknown>, signal: AbortSignal): Promise<T> {
  const res = await sourceFetch(ctx, graphqlUrl(conn.baseUrl), {
    method: "POST",
    headers: { ...conn.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: vars }),
    signal,
  });
  const body = (await res.json().catch(() => ({}))) as { data?: T | null; errors?: { message?: string }[] };
  if (!body.data) {
    if (body.errors?.length) throw sourceError("upstream", "GitHub rejected the query.", body.errors[0]?.message ?? "");
    throw sourceError("upstream", "GitHub returned no data.");
  }
  return body.data;
}

/** GraphQL with call sharing (same server, credential hash, query and variables, 30 s); `errors` without data -> upstream. */
export function githubGraphql<T>(ctx: SourceCtx, conn: ResolvedConnection, query: string, vars: Record<string, unknown>): Promise<T> {
  const key = `${conn.baseUrl}\n${credentialId(conn)}\n${query}\n${JSON.stringify(vars)}`;
  return sharedCall(key, (signal) => graphqlOnce<T>(ctx, conn, query, vars, signal), ctx.signal, ctx.now);
}

const MAX_ETAGS = 200;
const etags = new Map<string, { etag: string; data: unknown }>();

/** REST GET with ETag / If-None-Match; `path` has no leading slash. */
export async function githubRest<T>(ctx: SourceCtx, conn: ResolvedConnection, path: string): Promise<T> {
  const key = `${conn.baseUrl}\n${credentialId(conn)}\n${path}`;
  const hit = etags.get(key);
  const res = await sourceFetch(ctx, `${conn.baseUrl.replace(/\/+$/, "")}/${path}`, {
    headers: { ...conn.headers, ...(hit ? { "If-None-Match": hit.etag } : {}) },
  });
  if (res.status === 304) {
    if (!hit) throw sourceError("upstream", "GitHub returned no data.");
    return hit.data as T;
  }
  const data = (await res.json()) as T;
  const etag = res.headers.get("etag");
  if (etag) {
    etags.delete(key);
    etags.set(key, { etag, data });
    while (etags.size > MAX_ETAGS) etags.delete(etags.keys().next().value!);
  }
  return data;
}

const MAX_BACKOFF_MS = 15 * 60_000;
const suggestions = new Map<string, number>();

/** Below 10% remaining: min(15 min, max(base, previous suggestion) * 2), state per base URL; otherwise none (reset). */
export function rateSuggestion(baseUrl: string, rate: { remaining: number; limit: number } | null | undefined, baseMs: number): number | undefined {
  if (!rate || !(rate.limit > 0) || rate.remaining / rate.limit >= 0.1) {
    suggestions.delete(baseUrl);
    return undefined;
  }
  const next = Math.min(MAX_BACKOFF_MS, Math.max(baseMs, suggestions.get(baseUrl) ?? baseMs) * 2);
  suggestions.set(baseUrl, next);
  return next;
}

/** Test seam: forgets the shared calls, the ETags and the rate state. */
export function resetGithubClient(): void {
  for (const e of shared.values()) e.controller.abort();
  shared.clear();
  etags.clear();
  suggestions.clear();
}
