import { sourceFetch } from "../ext/g3";
import type { ResolvedConnection, SourceCtx } from "../types";
import { pickFieldIds, type FieldIds, type JiraRawIssue } from "./map";

type Raw = Record<string, any>;

const trimBase = (conn: ResolvedConnection): string => conn.baseUrl.replace(/\/+$/, "");

const jsonHeaders = (conn: ResolvedConnection): Record<string, string> => ({ ...conn.headers, "Content-Type": "application/json" });

/** HTTP status of a failed `sourceFetch`, read from the error's detail (`"404 Not Found"`); 0 when there is none. */
export function statusOf(err: unknown): number {
  const detail = (err as { detail?: unknown } | null)?.detail;
  const m = typeof detail === "string" ? /^(\d{3})\b/.exec(detail) : null;
  return m ? Number(m[1]) : 0;
}
export const isNotFound = (err: unknown): boolean => statusOf(err) === 404;
export const isBadRequest = (err: unknown): boolean => statusOf(err) === 400;
const isMissing = (err: unknown): boolean => statusOf(err) === 404 || statusOf(err) === 410;

async function json(res: Response): Promise<Raw> {
  return (await res.json()) as Raw;
}

export function searchV3Request(conn: ResolvedConnection, jql: string, fields: readonly string[], max: number, nextPageToken?: string): { url: string; init: RequestInit } {
  const body: Raw = { jql, maxResults: max, fields };
  if (nextPageToken) body.nextPageToken = nextPageToken;
  return { url: `${trimBase(conn)}/rest/api/3/search/jql`, init: { method: "POST", headers: jsonHeaders(conn), body: JSON.stringify(body) } };
}

export function searchV2Request(conn: ResolvedConnection, jql: string, fields: readonly string[], max: number, validateQuery?: "warn", startAt = 0): { url: string; init: RequestInit } {
  const q = new URLSearchParams({ jql, maxResults: String(max), fields: fields.join(",") });
  if (startAt > 0) q.set("startAt", String(startAt));
  if (validateQuery) q.set("validateQuery", validateQuery);
  return { url: `${trimBase(conn)}/rest/api/2/search?${q}`, init: { headers: conn.headers } };
}

const noV3 = new Set<string>();
const noApproxCount = new Set<string>();
const noV2 = new Set<string>();
/** `<base>|<KEY>` of rejected keys, to the time they may be tried again. */
const badKeys = new Map<string, number>();

/** Forgets what the process remembered (tests). */
export function resetJiraCaches(): void {
  noV3.clear();
  noApproxCount.clear();
  noV2.clear();
  badKeys.clear();
  fieldCache.clear();
  projectCache.clear();
}

const PAGE = 100;
const KEY_CHUNK = 100;
const BAD_KEY_MS = 10 * 60_000;

async function searchV3(ctx: SourceCtx, conn: ResolvedConnection, jql: string, fields: readonly string[], max: number): Promise<Raw[]> {
  const out: Raw[] = [];
  let token: string | undefined;
  while (out.length < max) {
    const r = searchV3Request(conn, jql, fields, Math.min(PAGE, max - out.length), token);
    const page = await json(await sourceFetch(ctx, r.url, r.init));
    const issues = (page.issues ?? []) as Raw[];
    out.push(...issues);
    token = typeof page.nextPageToken === "string" ? page.nextPageToken : undefined;
    if (!token || page.isLast === true || !issues.length) break;
  }
  return out.slice(0, max);
}

async function searchV2(ctx: SourceCtx, conn: ResolvedConnection, jql: string, fields: readonly string[], max: number): Promise<Raw[]> {
  const out: Raw[] = [];
  while (out.length < max) {
    const r = searchV2Request(conn, jql, fields, Math.min(PAGE, max - out.length), undefined, out.length);
    const page = await json(await sourceFetch(ctx, r.url, r.init));
    const issues = (page.issues ?? []) as Raw[];
    out.push(...issues);
    if (!issues.length || (typeof page.total === "number" && out.length >= page.total)) break;
  }
  return out.slice(0, max);
}

/** Up to `max` issues matching `jql`; v3 first, v2 when v3 answers 404 (remembered per base URL). */
export async function search(ctx: SourceCtx, conn: ResolvedConnection, jql: string, fields: readonly string[], max: number): Promise<Raw[]> {
  const base = trimBase(conn);
  if (!noV3.has(base)) {
    try {
      return await searchV3(ctx, conn, jql, fields, max);
    } catch (err) {
      if (!isNotFound(err)) throw err;
      noV3.add(base);
    }
  }
  return searchV2(ctx, conn, jql, fields, max);
}

const badKeyId = (base: string, key: string) => `${base}|${key.toUpperCase()}`;

async function searchChunk(ctx: SourceCtx, conn: ResolvedConnection, chunk: string[], fields: readonly string[]): Promise<Raw[]> {
  const base = trimBase(conn);
  const jql = `key in (${chunk.join(",")})`;
  let failure: unknown;
  try {
    return await search(ctx, conn, jql, fields, chunk.length);
  } catch (err) {
    if (!isBadRequest(err)) throw err;
    failure = err;
  }
  if (!noV2.has(base)) {
    try {
      const r = searchV2Request(conn, jql, fields, chunk.length, "warn");
      return ((await json(await sourceFetch(ctx, r.url, r.init))).issues ?? []) as Raw[];
    } catch (err) {
      if (ctx.signal.aborted) throw err;
      if (isMissing(err)) noV2.add(base);
      else failure = err;
    }
  }
  if (chunk.length === 1) {
    if (isBadRequest(failure)) badKeys.set(badKeyId(base, chunk[0]!), ctx.now() + BAD_KEY_MS);
    throw failure;
  }
  const mid = Math.ceil(chunk.length / 2);
  const out: Raw[] = [];
  let ok = false;
  let first: unknown;
  for (const half of [chunk.slice(0, mid), chunk.slice(mid)]) {
    try {
      out.push(...(await searchChunk(ctx, conn, half, fields)));
      ok = true;
    } catch (err) {
      if (ctx.signal.aborted) throw err;
      first ??= err;
    }
  }
  if (!ok) throw first;
  return out;
}

/** Issues of `keys` in parallel chunks of 100; failed chunks are skipped, throws only when every chunk failed. */
export async function searchKeys(ctx: SourceCtx, conn: ResolvedConnection, allKeys: readonly string[], fields: readonly string[]): Promise<JiraRawIssue[]> {
  const base = trimBase(conn);
  const now = ctx.now();
  for (const [k, until] of badKeys) if (until <= now) badKeys.delete(k);
  const keys = allKeys.filter((k) => !badKeys.has(badKeyId(base, k)));
  const chunks: string[][] = [];
  for (let i = 0; i < keys.length; i += KEY_CHUNK) chunks.push(keys.slice(i, i + KEY_CHUNK));
  const results = await Promise.allSettled(chunks.map((c) => searchChunk(ctx, conn, c, fields)));
  if (results.length && results.every((r) => r.status === "rejected")) throw (results[0] as PromiseRejectedResult).reason;
  return results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])) as JiraRawIssue[];
}

/** How many issues match `jql`: `approximate-count` on v3, then v2 `total`, then up to 100 results. */
export async function count(ctx: SourceCtx, conn: ResolvedConnection, jql: string): Promise<number> {
  const base = trimBase(conn);
  if (!noV3.has(base) && !noApproxCount.has(base)) {
    try {
      const res = await sourceFetch(ctx, `${base}/rest/api/3/search/approximate-count`, { method: "POST", headers: jsonHeaders(conn), body: JSON.stringify({ jql }) });
      return Number((await json(res)).count ?? 0);
    } catch (err) {
      if (!isNotFound(err)) throw err;
      noApproxCount.add(base);
    }
  }
  const r = searchV2Request(conn, jql, ["summary"], 0);
  try {
    return Number((await json(await sourceFetch(ctx, r.url, r.init))).total ?? 0);
  } catch (err) {
    if (!isNotFound(err)) throw err;
    return (await search(ctx, conn, jql, ["summary"], 100)).length;
  }
}

/** `GET /rest/agile/1.0<path>`. */
export async function agile(ctx: SourceCtx, conn: ResolvedConnection, path: string): Promise<Raw> {
  return json(await sourceFetch(ctx, `${trimBase(conn)}/rest/agile/1.0${path}`, { headers: conn.headers }));
}

/** `GET /rest/api/2<path>`. */
export async function apiGet(ctx: SourceCtx, conn: ResolvedConnection, path: string): Promise<unknown> {
  return (await sourceFetch(ctx, `${trimBase(conn)}/rest/api/2${path}`, { headers: conn.headers })).json();
}

const fieldCache = new Map<string, Promise<FieldIds>>();

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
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

/** Story points and sprint field ids, read once per base + user; 15 s timeout, failure gives none and is not cached. */
export function fieldIds(ctx: SourceCtx, conn: ResolvedConnection): Promise<FieldIds> {
  const key = `${trimBase(conn)}|${conn.user ?? ""}`;
  let hit = fieldCache.get(key);
  if (!hit) {
    hit = sourceFetch(ctx, `${trimBase(conn)}/rest/api/2/field`, { headers: conn.headers, signal: AbortSignal.timeout(15_000) })
      .then(async (res) => pickFieldIds(await res.json()))
      .catch(() => {
        fieldCache.delete(key);
        return {} as FieldIds;
      });
    fieldCache.set(key, hit);
  }
  return untilAborted(hit, ctx.signal);
}

const projectCache = new Map<string, { at: number; keys: string[] }>();
const PROJECT_TTL = 10 * 60_000;

/** Project keys of the Jira connection, cached 10 min per connection id; [] without a connection or on failure. */
export async function jiraProjectKeys(ctx: SourceCtx): Promise<string[]> {
  if (!ctx.hasConnection("jira")) return [];
  try {
    const conn = await ctx.connection("jira");
    const hit = projectCache.get(conn.id);
    if (hit && ctx.now() - hit.at < PROJECT_TTL) return hit.keys;
    const list = await apiGet(ctx, conn, "/project");
    const keys = (Array.isArray(list) ? list : []).map((p) => String((p as Raw)?.key ?? "")).filter(Boolean);
    projectCache.set(conn.id, { at: ctx.now(), keys });
    return keys;
  } catch {
    return [];
  }
}
