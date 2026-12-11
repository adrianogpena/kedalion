import { mapLimit } from "@kedalion/collectors";
import { AppError } from "@kedalion/contract";
import { notifyField, ticketPatternField } from "../base/config";
import { sourceError } from "../base/errors";
import { boardKeys } from "../ext/g10";
import type { DashboardSource, PanelField, PanelKind, ResolvedConnection, SourceCtx } from "../types";
import { githubGraphql, githubRest, rateSuggestion } from "./client";
import {
  buildQuery,
  ISSUE_MODES,
  mapIssues,
  mapOptions,
  mapPullRequests,
  PR_MODES,
  PR_REFRESH_MS,
  REPO_RE,
  searchTtl,
  type IssueItem,
  type Node,
  type PrItem,
  type RequiredChecks,
  type SearchData,
  type SearchResponse,
} from "./map";

const RATE = "rateLimit { remaining limit }";

const PR_ITEM_FIELDS = `number title url isDraft state headRefName headRefOid baseRefName updatedAt createdAt reviewDecision
        latestOpinionatedReviews(first: 20) { nodes { state author { login } commit { oid } } }
        additions deletions changedFiles mergeable mergeStateStatus
        autoMergeRequest { enabledAt }
        comments(first: 100) { nodes { author { login __typename } } }
        reviewThreads(first: 100) { nodes { isResolved comments(first: 1) { nodes { author { login __typename } } } } }
        author { login }
        repository { nameWithOwner }
        labels(first: 10) { nodes { name } }
        commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 50) { nodes { __typename ... on CheckRun { name status conclusion startedAt completedAt detailsUrl title summary checkSuite { createdAt workflowRun { workflow { name } } } } ... on StatusContext { context state targetUrl description createdAt } } } } } } }`;

export const PR_QUERY = `query($q: String!, $n: Int!) {
  search(query: $q, type: ISSUE, first: $n) {
    issueCount
    nodes {
      ... on PullRequest {
        ${PR_ITEM_FIELDS}
      }
    }
  }
  ${RATE}
}`;

export const ONE_PR_QUERY = `query($o: String!, $n: String!, $p: Int!) {
  repository(owner: $o, name: $n) { pullRequest(number: $p) { ${PR_ITEM_FIELDS} } }
  ${RATE}
}`;

export const ISSUE_QUERY = `query($q: String!, $n: Int!) {
  search(query: $q, type: ISSUE, first: $n) {
    issueCount
    nodes {
      ... on Issue {
        number title url state updatedAt
        author { login }
        repository { nameWithOwner }
        labels(first: 10) { nodes { name } }
        assignees(first: 5) { nodes { login } }
        comments { totalCount }
        milestone { title }
      }
    }
  }
  ${RATE}
}`;

const REQUIRED_TTL_MS = 10 * 60_000;
const REQUIRED_CONCURRENCY = 4;
const MAX_REQUIRED = 500;
const requiredCache = new Map<string, { at: number; contexts: string[] }>();

/** Test seam. */
export function resetRequiredCache(): void {
  requiredCache.clear();
}

/** Required status contexts per `repo@base` of the given PRs, from the branch rules (cached 10 min; empty when unreadable). */
async function requiredChecks(ctx: SourceCtx, conn: ResolvedConnection, nodes: readonly (Node | null | undefined)[]): Promise<RequiredChecks> {
  const keys = new Set<string>();
  for (const n of nodes) if (n?.repository?.nameWithOwner && n.baseRefName) keys.add(`${n.repository.nameWithOwner}@${n.baseRefName}`);
  const out = new Map<string, string[]>();
  await mapLimit([...keys], REQUIRED_CONCURRENCY, async (key) => {
    const cacheKey = `${conn.baseUrl}|${key}`;
    const hit = requiredCache.get(cacheKey);
    if (hit && ctx.now() - hit.at < REQUIRED_TTL_MS) {
      out.set(key, hit.contexts);
      return;
    }
    const at = key.lastIndexOf("@");
    const repo = key.slice(0, at);
    const base = key.slice(at + 1);
    let contexts: string[] = [];
    try {
      const rules = await githubRest<{ type?: string; parameters?: { required_status_checks?: { context?: string }[] } }[]>(
        ctx,
        conn,
        `repos/${repo}/rules/branches/${encodeURIComponent(base)}`,
      );
      contexts = rules
        .filter((r) => r.type === "required_status_checks")
        .flatMap((r) => (r.parameters?.required_status_checks ?? []).map((c) => c.context ?? ""))
        .filter(Boolean);
    } catch (err) {
      if (ctx.signal.aborted) throw err;
      const wait = err instanceof AppError && err.code === "source-rate-limited" ? err.params.retryAfterMs : undefined;
      if (typeof wait === "number") {
        ctx.hold(wait);
        out.set(key, []);
        return;
      }
    }
    if (requiredCache.size >= MAX_REQUIRED) requiredCache.delete(requiredCache.keys().next().value!);
    requiredCache.set(cacheKey, { at: ctx.now(), contexts });
    out.set(key, contexts);
  });
  return out;
}

/** `owner/name` or a `source-not-configured` error. */
export function needRepo(repo: string): string {
  const r = typeof repo === "string" ? repo.trim() : "";
  if (!REPO_RE.test(r)) throw sourceError("not-configured", "Set a repository as owner/name.");
  return r;
}

function withLinked(ctx: SourceCtx, items: PrItem[]): PrItem[] {
  let board: Set<string> | undefined;
  try {
    board = boardKeys(ctx.db);
  } catch {
    board = undefined;
  }
  if (!board) return items;
  const keys = board;
  return items.map((pr) => ({ ...pr, linked: !!pr.ticket && keys.has(pr.ticket.toUpperCase()) }));
}

/** One PR with full detail; undefined when it does not exist. */
export async function fetchPrItem(ctx: SourceCtx, conn: ResolvedConnection, repo: string, number: number, ticketPattern: string): Promise<PrItem | undefined> {
  const [owner, name] = needRepo(repo).split("/");
  const res = await githubGraphql<{ repository?: { pullRequest?: Node | null } | null }>(ctx, conn, ONE_PR_QUERY, { o: owner, n: name, p: number });
  const node = res.repository?.pullRequest;
  if (!node) return undefined;
  const required = await requiredChecks(ctx, conn, [node]);
  const data = mapPullRequests({ search: { nodes: [node] } }, mapOptions(ctx.settings().github, ticketPattern, required));
  return withLinked(ctx, data.items)[0];
}

interface SearchConfig {
  mode: string;
  repo: string;
  query: string;
  max: number;
  ticketPattern?: string;
  [key: string]: unknown;
}

async function search(kind: "pr" | "issue", config: SearchConfig, ctx: SourceCtx): Promise<{ conn: ResolvedConnection; res: SearchResponse; next: number | undefined }> {
  const q = buildQuery(kind, config.mode, config.repo, config.query);
  if (!q) throw sourceError("not-configured", kind === "pr" ? "The pull request search is not set up." : "The issue search is not set up.");
  const conn = await ctx.connection("github");
  const res = await githubGraphql<SearchResponse>(ctx, conn, kind === "pr" ? PR_QUERY : ISSUE_QUERY, { q, n: config.max });
  const rate = res.rateLimit ? { remaining: res.rateLimit.remaining ?? 0, limit: res.rateLimit.limit ?? 0 } : undefined;
  return { conn, res, next: rateSuggestion(conn.baseUrl, rate, PR_REFRESH_MS) };
}

function prHeading(pr: PrItem, isNew: boolean): string {
  if (isNew) return "New PR added";
  if (pr.state === "merged") return "Merged";
  if (pr.state === "closed") return "Closed";
  switch (pr.ci) {
    case "pass":
      return "Passed";
    case "fail":
      return "Failed";
    case "pending":
      return "Running";
    case "policy":
      return "Policy pending";
    default:
      return "No checks";
  }
}

async function fetchPrList(kind: string, config: SearchConfig, ctx: SourceCtx): Promise<SearchData<PrItem>> {
  const { conn, res, next } = await search("pr", config, ctx);
  const required = await requiredChecks(ctx, conn, res.search?.nodes ?? []);
  const data = mapPullRequests(res, mapOptions(ctx.settings().github, config.ticketPattern ?? "", required));
  const items = withLinked(ctx, data.items);
  ctx.changes(items, {
    key: (pr) => pr.id,
    sig: (pr) => [pr.state, pr.review, pr.ci, `${pr.checks.passed}/${pr.checks.total}`].join("|"),
    title: "Pull requests",
    line: (pr) => pr.title,
    heading: prHeading,
    url: (pr) => pr.url,
    panel: kind,
  });
  return { ...data, items, ...(next ? { nextRefreshMs: next } : {}) };
}

const ttl = (_config: unknown, data: SearchData<object> | undefined): number => searchTtl(data);

/** `github-prs` (without its `pr`/`rc` actions, g8), `github-pr-query`, `github-issues`. */
export function githubListSources(): DashboardSource[] {
  const prs: DashboardSource<SearchConfig, SearchData<PrItem>> = {
    id: "github-prs",
    fields: PR_SOURCE_FIELDS,
    connections: ["github"],
    settings: ["dashboard.github"],
    notifies: true,
    ttl,
    fetch: (config, ctx) => fetchPrList("github-prs", config, ctx),
  };
  const prQuery: DashboardSource<SearchConfig, SearchData<PrItem>> = {
    id: "github-pr-query",
    fields: PR_QUERY_SOURCE_FIELDS,
    connections: ["github"],
    settings: ["dashboard.github"],
    notifies: true,
    ttl,
    fetch: (config, ctx) => fetchPrList("github-pr-query", { ...config, mode: "custom" }, ctx),
  };
  const issues: DashboardSource<SearchConfig, SearchData<IssueItem>> = {
    id: "github-issues",
    fields: ISSUE_SOURCE_FIELDS,
    connections: ["github"],
    settings: ["dashboard.github"],
    notifies: true,
    ttl,
    async fetch(config, ctx) {
      const { res, next } = await search("issue", config, ctx);
      const data = mapIssues(res);
      ctx.changes(data.items, {
        key: (i) => i.id,
        sig: (i) => [i.state, i.assignees.join(","), i.title].join("|"),
        title: "Issues",
        line: (i) => `${i.repo}#${i.number} ${i.title} (${i.state})`,
        url: (i) => i.url,
        panel: "github-issues",
      });
      return { ...data, ...(next ? { nextRefreshMs: next } : {}) };
    },
  };
  return [prs, prQuery, issues];
}

// --- kinds ------------------------------------------------------------------------------------

export const PR_COLUMNS = ["repo", "author", "review", "checks", "labels", "branch", "ticket", "size", "created", "updated"] as const;
export const ISSUE_COLUMNS = ["repo", "author", "labels", "assignees", "comments", "milestone", "updated"] as const;

const repoField: PanelField = { key: "repo", type: "string", default: "", maxLength: 100, options: "github-repos" };
const queryField: PanelField = { key: "query", type: "string", default: "", maxLength: 300 };
const maxField: PanelField = { key: "max", type: "number", default: 15, min: 1, max: 50, integer: true };
const densityField: PanelField = { key: "density", type: "enum", default: "detailed", values: ["detailed", "compact"] };
const rcLabelField: PanelField = { key: "rcLabel", type: "labels", default: [], options: "github-labels" };

const columnsField = (values: readonly string[], dflt: string[]): PanelField => ({ key: "columns", type: "list", default: dflt, values });

const PR_FIELDS: readonly PanelField[] = [
  { key: "mode", type: "enum", default: "mine", values: PR_MODES },
  repoField,
  queryField,
  maxField,
  columnsField(PR_COLUMNS, ["repo", "review", "checks", "updated"]),
  densityField,
  ticketPatternField(),
  rcLabelField,
  notifyField(true),
];

const PR_QUERY_FIELDS: readonly PanelField[] = [
  { ...queryField, default: "is:open review-requested:@me" },
  maxField,
  columnsField(PR_COLUMNS, ["repo", "review", "checks", "updated"]),
  densityField,
  ticketPatternField(),
  rcLabelField,
  notifyField(true),
];

const ISSUE_FIELDS: readonly PanelField[] = [
  { key: "mode", type: "enum", default: "assigned", values: ISSUE_MODES },
  repoField,
  queryField,
  maxField,
  columnsField(ISSUE_COLUMNS, ["repo", "labels", "updated"]),
  densityField,
  notifyField(false),
];

const sourceFields = (list: readonly PanelField[]): readonly PanelField[] => list.filter((f) => f.key !== "columns" && f.key !== "density");
const PR_SOURCE_FIELDS = sourceFields(PR_FIELDS);
const PR_QUERY_SOURCE_FIELDS = sourceFields(PR_QUERY_FIELDS);
const ISSUE_SOURCE_FIELDS = sourceFields(ISSUE_FIELDS);

const SIZE = { w: 8, h: 14, minW: 2, minH: 6 };

export function githubListKinds(): PanelKind[] {
  return [
    { id: "github-prs", category: "github", size: SIZE, fields: PR_FIELDS, source: "github-prs" },
    { id: "github-pr-query", category: "github", size: SIZE, fields: PR_QUERY_FIELDS, source: "github-pr-query" },
    { id: "github-issues", category: "github", size: SIZE, fields: ISSUE_FIELDS, source: "github-issues" },
  ];
}
