import { createHash } from "node:crypto";
import { mapLimit } from "@kedalion/collectors";
import type { TrackedPr } from "../ext/g8";
import { githubGraphql } from "../github/client";
import type { ResolvedConnection, SourceCtx } from "../types";
import { refKey, type PrRef } from "./refs";
import { fetchPrs, readRefs } from "./tracked";

const POOL_QUERY = `query($mine: String!, $review: String!) {
  mine: search(query: $mine, type: ISSUE, first: 50) { nodes { ... on PullRequest { number repository { nameWithOwner } } } }
  review: search(query: $review, type: ISSUE, first: 50) { nodes { ... on PullRequest { number repository { nameWithOwner } } } }
}`;

type PoolNode = { number: number; repository?: { nameWithOwner: string } };

const KEY_CHUNK = 10;
const KEY_PRS = 10;
const KEY_CACHE_MS = 5 * 60_000;
const KEY_CACHE_MAX = 500;
const CONCURRENCY = 4;
const keyCache = new Map<string, { refs: PrRef[]; expires: number }>();

/** Test seam. */
export function resetPoolCache(): void {
  keyCache.clear();
}

const splitRepo = (name: string | undefined): [string, string] | undefined => {
  const [owner, repo] = name?.split("/") ?? [];
  return owner && repo ? [owner, repo] : undefined;
};

/** Refs of PRs (any state, any author) whose title or branch has one of `keys` as a whole word; one search per key, cached 5 min per key. A failed chunk is silent and not cached. */
async function findKeyPrRefs(ctx: SourceCtx, conn: ResolvedConnection, keys: readonly string[]): Promise<PrRef[]> {
  const now = ctx.now();
  for (const [k, v] of keyCache) if (v.expires <= now) keyCache.delete(k);
  const prefix = `${conn.baseUrl}|${conn.user ?? ""}|${createHash("sha256").update(conn.token).digest("hex")}|`;
  const cached: PrRef[] = [];
  const missing: string[] = [];
  for (const key of keys) {
    const hit = keyCache.get(prefix + key.toUpperCase());
    if (hit) cached.push(...hit.refs);
    else missing.push(key);
  }
  const starts = Array.from({ length: Math.ceil(missing.length / KEY_CHUNK) }, (_, c) => c * KEY_CHUNK);
  const parts = await mapLimit(starts, CONCURRENCY, async (i) => {
    const out: PrRef[] = [];
    const chunk = missing.slice(i, i + KEY_CHUNK);
    const query = `query(${chunk.map((_, k) => `$q${k}: String!`).join(", ")}) {
${chunk.map((_, k) => `  k${k}: search(query: $q${k}, type: ISSUE, first: ${KEY_PRS}) { nodes { ... on PullRequest { number title headRefName repository { nameWithOwner } } } }`).join("\n")}
}`;
    const vars: Record<string, unknown> = {};
    chunk.forEach((key, k) => Object.assign(vars, { [`q${k}`]: `is:pr in:title,body "${key.replace(/"/g, "")}" sort:updated-desc` }));
    let res: Record<string, { nodes: ({ number: number; title: string; headRefName?: string; repository?: { nameWithOwner: string } } | null)[] } | null | undefined>;
    try {
      res = await githubGraphql(ctx, conn, query, vars);
    } catch (err) {
      if (ctx.signal.aborted) throw err;
      return out;
    }
    chunk.forEach((key, k) => {
      const answer = res[`k${k}`];
      if (!answer) return;
      const whole = new RegExp(`(?<![A-Za-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\d)`, "i");
      const found: PrRef[] = [];
      for (const node of answer.nodes ?? []) {
        const parts = splitRepo(node?.repository?.nameWithOwner);
        if (node && parts && (whole.test(node.title) || whole.test(node.headRefName ?? ""))) found.push({ owner: parts[0], repo: parts[1], number: node.number });
      }
      while (keyCache.size >= KEY_CACHE_MAX) {
        const oldest = keyCache.keys().next().value;
        if (oldest === undefined) break;
        keyCache.delete(oldest);
      }
      keyCache.set(prefix + key.toUpperCase(), { refs: found, expires: ctx.now() + KEY_CACHE_MS });
      out.push(...found);
    });
    return out;
  });
  return [...cached, ...parts.flat()];
}

/** My open PRs (`mine`), review-requested (`review`), tracked refs (`tracked`) and, per ticket key, any PR found by search (no scope); deduped by owner/repo/number, case-insensitive. */
export async function prPool(ctx: SourceCtx, conn: ResolvedConnection, keys: readonly string[], opts: { readyLabel: readonly string[] }): Promise<TrackedPr[]> {
  const labels = { readyLabel: opts.readyLabel, rcLabel: [] as string[] };
  const uniqueKeys = [...new Map(keys.filter(Boolean).map((k) => [k.toUpperCase(), k])).values()].slice(0, KEY_CACHE_MAX);
  const trackedRefs = readRefs(ctx);
  const [res, trackedPrs, keyRefs] = await Promise.all([
    githubGraphql<Record<"mine" | "review", { nodes: (PoolNode | null)[] }>>(ctx, conn, POOL_QUERY, { mine: "is:pr is:open author:@me", review: "is:pr is:open review-requested:@me" }),
    fetchPrs(ctx, conn, trackedRefs, labels),
    uniqueKeys.length ? findKeyPrRefs(ctx, conn, uniqueKeys) : Promise.resolve<PrRef[]>([]),
  ]);
  const scoped = (["mine", "review"] as const).flatMap((scope) =>
    (res[scope]?.nodes ?? []).flatMap((node) => {
      const parts = splitRepo(node?.repository?.nameWithOwner);
      return node && parts ? [{ scope, ref: { owner: parts[0], repo: parts[1], number: node.number } }] : [];
    }),
  );
  const unique = [...new Map(scoped.map((s) => [refKey(s.ref), s.ref])).values()];
  const byKey = new Map((await fetchPrs(ctx, conn, unique, labels)).map((p) => [refKey(p), p]));
  const out: TrackedPr[] = [];
  const seen = new Set<string>();
  const add = (pr: TrackedPr): void => {
    const k = refKey(pr);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(pr);
  };
  for (const { scope, ref } of scoped) {
    const pr = byKey.get(refKey(ref));
    if (pr) add({ ...pr, scope });
  }
  for (const pr of trackedPrs) add({ ...pr, scope: "tracked" });
  const rest = keyRefs.filter((r) => !seen.has(refKey(r)));
  if (rest.length) {
    try {
      const found = await fetchPrs(ctx, conn, [...new Map(rest.map((r) => [refKey(r), r])).values()], labels);
      for (const pr of found) add(pr);
    } catch (err) {
      if (ctx.signal.aborted) throw err;
    }
  }
  return out;
}
