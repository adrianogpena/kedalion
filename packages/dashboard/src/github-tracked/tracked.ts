import { mapLimit } from "@kedalion/collectors";
import type { TrackedPr } from "../ext/g8";
import { githubGraphql } from "../github/client";
import { summarizeChecks, type ContextNode } from "../github/checks";
import type { ResolvedConnection, SourceCtx } from "../types";
import { MAX_TRACKED, sameRef, type PrRef } from "./refs";

export interface PrNode {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  state: string;
  merged?: boolean;
  headRefName: string;
  labels?: { nodes?: { name: string }[] };
  reviewDecision?: string | null;
  latestReviews?: { nodes?: { state: string }[] };
  commits?: { nodes?: { commit?: { statusCheckRollup?: { contexts?: { nodes?: ContextNode[] } } | null } }[] };
}

export type LabelSetting = string | readonly string[] | undefined;

export const hasLabel = (labels: readonly string[], wanted: LabelSetting): boolean => {
  const list = wanted === undefined ? [] : typeof wanted === "string" ? [wanted] : wanted;
  return list.some((raw) => {
    const w = String(raw).trim().toLowerCase();
    return !!w && labels.some((l) => l.toLowerCase().includes(w));
  });
};

const DECISIONS = ["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"] as const;

export function toTrackedPr(node: PrNode, ref: PrRef, opts: { readyLabel?: LabelSetting; rcLabel?: LabelSetting }): TrackedPr {
  const labels = (node.labels?.nodes ?? []).map((l) => l.name);
  const decision = DECISIONS.find((d) => d === node.reviewDecision) ?? null;
  const contexts = node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes;
  return {
    owner: ref.owner,
    repo: ref.repo,
    number: node.number,
    title: node.title,
    url: node.url,
    state: node.merged || node.state === "MERGED" ? "merged" : node.state === "CLOSED" ? "closed" : "open",
    draft: node.isDraft,
    branch: node.headRefName,
    labels,
    reviewDecision: decision,
    changesRequested: (node.latestReviews?.nodes ?? []).some((r) => r.state === "CHANGES_REQUESTED"),
    checks: summarizeChecks(contexts),
    ready: hasLabel(labels, opts.readyLabel),
    rc: hasLabel(labels, opts.rcLabel),
  };
}

const PR_FIELDS = `number title url isDraft state merged headRefName
  labels(first: 30) { nodes { name } }
  reviewDecision
  latestReviews(first: 50) { nodes { state } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes { __typename ... on CheckRun { name status conclusion startedAt completedAt detailsUrl title summary checkSuite { createdAt workflowRun { workflow { name } } } } ... on StatusContext { context state targetUrl description createdAt } } } } } } }`;

const CHUNK = 5;
const CONCURRENCY = 4;

export interface LabelOptions {
  readyLabel?: LabelSetting;
  rcLabel?: LabelSetting;
}

/** The PRs of `refs` (chunks of 5 per GraphQL request, 4 at once), in the order of `refs`; PRs that no longer resolve are left out. */
export async function fetchPrs(ctx: SourceCtx, conn: ResolvedConnection, refs: readonly PrRef[], opts: LabelOptions): Promise<TrackedPr[]> {
  const out: (TrackedPr | undefined)[] = new Array(refs.length);
  const starts = Array.from({ length: Math.ceil(refs.length / CHUNK) }, (_, c) => c * CHUNK);
  await mapLimit(starts, CONCURRENCY, async (i) => {
    const chunk = refs.slice(i, i + CHUNK);
    const query = `query(${chunk.map((_, k) => `$o${k}: String!, $n${k}: String!, $p${k}: Int!`).join(", ")}) {
${chunk.map((_, k) => `  t${k}: repository(owner: $o${k}, name: $n${k}) { pullRequest(number: $p${k}) { ${PR_FIELDS} } }`).join("\n")}
}`;
    const vars: Record<string, unknown> = {};
    chunk.forEach((r, k) => Object.assign(vars, { [`o${k}`]: r.owner, [`n${k}`]: r.repo, [`p${k}`]: r.number }));
    const res = await githubGraphql<Record<string, { pullRequest: PrNode | null } | null>>(ctx, conn, query, vars);
    chunk.forEach((ref, k) => {
      const node = res[`t${k}`]?.pullRequest;
      if (node) out[i + k] = toTrackedPr(node, ref, opts);
    });
  });
  return out.filter((p): p is TrackedPr => !!p);
}

// --- persistence (table tracked_pr) ------------------------------------------------------------

export function readRefs(ctx: Pick<SourceCtx, "db">): PrRef[] {
  return ctx.db.all<PrRef>("SELECT owner, repo, number FROM tracked_pr ORDER BY position, rowid LIMIT ?", [MAX_TRACKED]);
}

/** A duplicate (case-insensitive) or the 51st is ignored. */
export function addRef(ctx: Pick<SourceCtx, "db">, ref: PrRef): void {
  ctx.db.transaction(() => {
    const refs = readRefs(ctx);
    if (refs.length >= MAX_TRACKED || refs.some((r) => sameRef(r, ref))) return;
    const next = (ctx.db.get<{ p: number | null }>("SELECT MAX(position) AS p FROM tracked_pr")?.p ?? -1) + 1;
    ctx.db.run("INSERT INTO tracked_pr (owner, repo, number, position) VALUES (?, ?, ?, ?)", [ref.owner, ref.repo, ref.number, next]);
  });
}

export function removeRef(ctx: Pick<SourceCtx, "db">, ref: PrRef): void {
  ctx.db.run("DELETE FROM tracked_pr WHERE lower(owner) = lower(?) AND lower(repo) = lower(?) AND number = ?", [ref.owner, ref.repo, ref.number]);
}
