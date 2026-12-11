import { notifyField } from "../base/config";
import { sourceError } from "../base/errors";
import { githubGraphql, githubRest, needRepo } from "../ext/g6";
import type { DashboardSource, PanelField, PanelKind, ResolvedConnection, SourceCtx } from "../types";
import {
  latestSettledRuns,
  mapNotifications,
  mapReleases,
  mapRepoStats,
  mapRuns,
  NOTIFICATION_COLUMNS,
  OVERVIEW_STATS,
  RUN_COLUMNS,
  runsPath,
  runsRefreshMs,
  type NotificationItem,
  type ReleaseItem,
  type RepoResponse,
  type RepoStats,
  type RunsData,
} from "./map";

const NOTIFICATIONS_TTL_MS = 5 * 60_000;
const RELEASES_TTL_MS = 30 * 60_000;
const OVERVIEW_TTL_MS = 10 * 60_000;

const repoField = (options = "github-repos"): PanelField => ({ key: "repo", type: "string", default: "", maxLength: 100, options });
const maxField: PanelField = { key: "max", type: "number", default: 10, min: 1, max: 50, integer: true };
const columnsField = (values: readonly string[], dflt: string[]): PanelField => ({ key: "columns", type: "list", default: dflt, values });

const ACTIONS_FIELDS: readonly PanelField[] = [
  repoField(),
  { key: "branch", type: "string", default: "", maxLength: 100, options: "github-branches" },
  { key: "workflow", type: "string", default: "", maxLength: 100, options: "github-workflows" },
  maxField,
  columnsField(RUN_COLUMNS, ["branch", "duration", "updated"]),
  notifyField(true),
];

const NOTIFICATIONS_FIELDS: readonly PanelField[] = [
  { key: "participatingOnly", type: "boolean", default: false },
  maxField,
  columnsField(NOTIFICATION_COLUMNS, ["repo", "reason", "updated"]),
  notifyField(false),
];

const RELEASES_FIELDS: readonly PanelField[] = [repoField(), maxField, { key: "includePrereleases", type: "boolean", default: false }, notifyField(true)];

const OVERVIEW_FIELDS: readonly PanelField[] = [
  repoField(),
  { key: "show", type: "list", default: ["stars", "forks", "issues", "prs"], values: OVERVIEW_STATS },
];

const sourceFields = (list: readonly PanelField[]): readonly PanelField[] => list.filter((f) => f.key !== "columns" && f.key !== "show");

interface RepoConfig {
  repo: string;
  max: number;
  notify?: unknown;
  [key: string]: unknown;
}

async function fetchActions(config: RepoConfig & { branch?: string; workflow?: string }, ctx: SourceCtx): Promise<RunsData> {
  const repo = needRepo(config.repo);
  const conn = await ctx.connection("github");
  const raw = await githubRest<Parameters<typeof mapRuns>[0]>(ctx, conn, runsPath(repo, config.branch ?? "", config.workflow ?? "", config.max));
  const data = mapRuns(raw, config.max);
  ctx.changes(latestSettledRuns(data.items), {
    key: (r) => r.workflow || r.title,
    sig: (r) => r.status,
    title: "Workflow runs",
    line: (r) => `${r.workflow || r.title} ${r.status === "failure" ? "failed" : "recovered"}${r.branch ? ` on ${r.branch}` : ""}`,
    url: (r) => r.url,
    panel: "github-actions",
  });
  return data;
}

async function fetchNotifications(config: { participatingOnly?: boolean; max: number }, ctx: SourceCtx): Promise<{ items: NotificationItem[] }> {
  const conn = await ctx.connection("github");
  const q = new URLSearchParams({ per_page: String(config.max) });
  if (config.participatingOnly) q.set("participating", "true");
  const raw = await githubRest<Parameters<typeof mapNotifications>[0]>(ctx, conn, `notifications?${q}`);
  const data = mapNotifications(raw, config.max);
  ctx.changes(data.items, {
    key: (n) => n.id,
    sig: () => "",
    title: "GitHub notifications",
    line: (n) => `${n.repo}: ${n.title}`,
    url: (n) => n.url,
    panel: "github-notifications",
  });
  return data;
}

async function fetchReleases(config: RepoConfig & { includePrereleases?: boolean }, ctx: SourceCtx): Promise<{ items: ReleaseItem[] }> {
  const repo = needRepo(config.repo);
  const conn = await ctx.connection("github");
  const raw = await githubRest<Parameters<typeof mapReleases>[0]>(ctx, conn, `repos/${repo}/releases?per_page=${Math.min(100, config.max * 2)}`);
  const data = mapReleases(raw, config.max, !!config.includePrereleases);
  ctx.changes(data.items, {
    key: (r) => r.id,
    sig: () => "",
    title: `New release in ${repo}`,
    line: (r) => r.name,
    url: (r) => r.url,
    panel: "github-releases",
  });
  return data;
}

const OVERVIEW_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    url stargazerCount forkCount
    issues(states: OPEN) { totalCount }
    pullRequests(states: OPEN) { totalCount }
    watchers { totalCount }
    pushedAt
    defaultBranchRef { name target { ... on Commit { statusCheckRollup { state } } } }
  }
}`;

async function fetchOverview(config: { repo: string }, ctx: SourceCtx): Promise<RepoStats> {
  const [owner, name] = needRepo(config.repo).split("/");
  const conn = await ctx.connection("github");
  const res = await githubGraphql<RepoResponse>(ctx, conn, OVERVIEW_QUERY, { owner, name });
  const stats = mapRepoStats(res);
  if (!stats) throw sourceError("upstream", "Repository not found.");
  return stats;
}

// --- option sources -----------------------------------------------------------------------------

type Option = { value: string; label?: string };

const LABEL_POOL_QUERY = `query {
  mine: search(query: "is:pr is:open author:@me", type: ISSUE, first: 50) { nodes { ... on PullRequest { repository { nameWithOwner } } } }
  review: search(query: "is:pr is:open review-requested:@me", type: ISSUE, first: 50) { nodes { ... on PullRequest { repository { nameWithOwner } } } }
}`;
const LABEL_REPOS = 12;

/** The labels of the repositories behind the user's open and review-requested PRs, sorted and unique. */
export async function fetchPrLabels(ctx: SourceCtx, conn: ResolvedConnection): Promise<string[]> {
  const pool = await githubGraphql<Record<"mine" | "review", { nodes: ({ repository?: { nameWithOwner: string } } | null)[] }>>(ctx, conn, LABEL_POOL_QUERY, {});
  const repos = [...new Set([...pool.mine.nodes, ...pool.review.nodes].flatMap((n) => (n?.repository?.nameWithOwner ? [n.repository.nameWithOwner] : [])))].slice(0, LABEL_REPOS);
  if (!repos.length) return [];
  const parts = repos.map((r, i) => {
    const [owner, name] = r.split("/");
    return `r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { labels(first: 100) { nodes { name } } }`;
  });
  const res = await githubGraphql<Record<string, { labels?: { nodes?: ({ name: string } | null)[] } } | null>>(ctx, conn, `query { ${parts.join(" ")} }`, {});
  const names = new Set<string>();
  for (const v of Object.values(res)) for (const l of v?.labels?.nodes ?? []) if (l?.name) names.add(l.name);
  return [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/** Repo of an option request: `payload.repo`, a string payload, else `config.repo`; undefined when invalid. */
function repoOf(payload: unknown, config: unknown): string | undefined {
  const fromPayload = typeof payload === "string" ? payload : (payload as { repo?: unknown } | null | undefined)?.repo;
  const raw = typeof fromPayload === "string" && fromPayload.trim() ? fromPayload : (config as { repo?: unknown } | null | undefined)?.repo;
  try {
    return needRepo(typeof raw === "string" ? raw : "");
  } catch {
    return undefined;
  }
}

async function options(ctx: SourceCtx, run: (conn: ResolvedConnection) => Promise<Option[]>): Promise<Option[]> {
  try {
    return await run(await ctx.connection("github"));
  } catch {
    return [];
  }
}

function optionSources(): DashboardSource[] {
  return [
    {
      id: "github-labels",
      fields: [],
      actions: {
        "github-labels": (_p, _c, ctx) => options(ctx, async (conn) => (await fetchPrLabels(ctx, conn)).map((value) => ({ value, label: value }))),
      },
    },
    {
      id: "github-repos",
      fields: [],
      actions: {
        "github-repos": (_p, _c, ctx) =>
          options(ctx, async (conn) => {
            const raw = await githubRest<{ full_name?: string }[]>(ctx, conn, "user/repos?per_page=100&sort=pushed");
            return raw.flatMap((r) => (r.full_name ? [{ value: r.full_name, label: r.full_name }] : []));
          }),
      },
    },
    {
      id: "github-branches",
      fields: [repoField()],
      actions: {
        "github-branches": (payload, config, ctx) => {
          const repo = repoOf(payload, config);
          if (!repo) return [];
          return options(ctx, async (conn) => {
            const raw = await githubRest<{ name?: string }[]>(ctx, conn, `repos/${repo}/branches?per_page=100`);
            return raw.flatMap((b) => (b.name ? [{ value: b.name, label: b.name }] : []));
          });
        },
      },
    },
    {
      id: "github-workflows",
      fields: [repoField()],
      actions: {
        "github-workflows": (payload, config, ctx) => {
          const repo = repoOf(payload, config);
          if (!repo) return [];
          return options(ctx, async (conn) => {
            const raw = await githubRest<{ workflows?: { name?: string; path?: string }[] }>(ctx, conn, `repos/${repo}/actions/workflows?per_page=100`);
            return (raw.workflows ?? []).flatMap((w) => {
              if (!w.path) return [];
              const file = w.path.split("/").pop() ?? w.path;
              return [{ value: file, label: w.name || file }];
            });
          });
        },
      },
    },
  ];
}

export function githubRepoSources(): DashboardSource[] {
  const actions: DashboardSource<RepoConfig & { branch?: string; workflow?: string }, RunsData> = {
    id: "github-actions",
    fields: sourceFields(ACTIONS_FIELDS),
    connections: ["github"],
    notifies: true,
    ttl: (_config, data) => runsRefreshMs(data),
    fetch: fetchActions,
  };
  const notifications: DashboardSource<{ participatingOnly?: boolean; max: number }, { items: NotificationItem[] }> = {
    id: "github-notifications",
    fields: sourceFields(NOTIFICATIONS_FIELDS),
    connections: ["github"],
    notifies: true,
    ttl: NOTIFICATIONS_TTL_MS,
    fetch: fetchNotifications,
  };
  const releases: DashboardSource<RepoConfig & { includePrereleases?: boolean }, { items: ReleaseItem[] }> = {
    id: "github-releases",
    fields: sourceFields(RELEASES_FIELDS),
    connections: ["github"],
    notifies: true,
    ttl: RELEASES_TTL_MS,
    fetch: fetchReleases,
  };
  const overview: DashboardSource<{ repo: string }, RepoStats> = {
    id: "github-overview",
    fields: sourceFields(OVERVIEW_FIELDS),
    connections: ["github"],
    ttl: OVERVIEW_TTL_MS,
    fetch: fetchOverview,
  };
  return [actions, notifications, releases, overview, ...optionSources()];
}

export function githubRepoKinds(): PanelKind[] {
  return [
    { id: "github-actions", category: "github", size: { w: 8, h: 12, minW: 2, minH: 5 }, fields: ACTIONS_FIELDS, source: "github-actions" },
    { id: "github-notifications", category: "github", size: { w: 6, h: 12, minW: 2, minH: 5 }, fields: NOTIFICATIONS_FIELDS, source: "github-notifications" },
    { id: "github-releases", category: "github", size: { w: 6, h: 10, minW: 2, minH: 5 }, fields: RELEASES_FIELDS, source: "github-releases" },
    { id: "github-overview", category: "github", size: { w: 8, h: 6, minW: 2, minH: 4 }, fields: OVERVIEW_FIELDS, source: "github-overview" },
  ];
}
