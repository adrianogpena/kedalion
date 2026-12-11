import { dashboardInvalid, dashboardNotFound, notifyField, sourceError } from "../ext/g3";
import type { DashboardSource, PanelField, PanelKind, SourceCtx } from "../types";
import { agile, apiGet, count, fieldIds, jiraProjectKeys, search } from "./client";
import { infoFields, mapInfo } from "./info";
import { breakdown, mapJiraIssue, mapSprint, refreshMs, requestFields, type JiraIssue, type Slice, type SprintData } from "./map";

export { jiraProjectKeys };

export const DEFAULT_JQL = "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC";
const COUNT_JQL = "assignee = currentUser() AND resolution = Unresolved";
const ISSUE_COLUMNS = ["type", "priority", "status", "assignee", "reporter", "updated", "due", "sprint"];
const SPRINT_COLUMNS = ["assignee", "points", "type"];
const REFRESH_MINUTES = [1, 5, 15, 30];

const refreshField: PanelField = { key: "refreshMin", type: "enum", default: 5, values: REFRESH_MINUTES };
const jqlField = (def: string): PanelField => ({ key: "jql", type: "text", default: def, maxLength: 2000, options: "jira-filters" });

export const ISSUES_FIELDS: readonly PanelField[] = [
  jqlField(DEFAULT_JQL),
  { key: "max", type: "number", default: 15, min: 1, max: 50, integer: true },
  { key: "view", type: "enum", default: "list", values: ["list", "board"] },
  { key: "columns", type: "list", default: ["status", "priority", "updated"], values: ISSUE_COLUMNS },
  { key: "groupBy", type: "enum", default: "none", values: ["none", "status", "assignee", "priority"] },
  refreshField,
  notifyField(true),
];
export const COUNT_FIELDS: readonly PanelField[] = [
  jqlField(COUNT_JQL),
  { key: "label", type: "string", default: "", maxLength: 60 },
  { key: "display", type: "enum", default: "number", values: ["number", "status", "assignee", "priority"] },
  refreshField,
  notifyField(false),
];
export const SPRINT_FIELDS: readonly PanelField[] = [
  { key: "boardId", type: "number", default: 0, min: 0, max: 1_000_000, integer: true, options: "jira-boards" },
  { key: "columns", type: "list", default: ["assignee", "points"], values: SPRINT_COLUMNS },
  refreshField,
  notifyField(true),
];

export const JQL_PRESETS: { value: string; label: string }[] = [
  { value: DEFAULT_JQL, label: "Assigned to me, unresolved" },
  { value: "reporter = currentUser() AND resolution = Unresolved ORDER BY updated DESC", label: "Reported by me, unresolved" },
  { value: "sprint in openSprints() AND assignee = currentUser() ORDER BY updated DESC", label: "My issues in open sprints" },
  { value: "watcher = currentUser() AND resolution = Unresolved ORDER BY updated DESC", label: "Watched by me, unresolved" },
];

export interface IssuesData {
  issues: JiraIssue[];
}
export interface CountData {
  total: number;
  slices: Slice[];
  /** Issues the slices count, when that is fewer than `total`. */
  sampled?: number;
}

const BREAKDOWN_CAP = 1000;
const SPRINT_CAP = 1000;
export const KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

const needJql = (jql: string): void => {
  if (!jql.trim()) throw sourceError("not-configured", "The Jira search is not set up.");
};

/** Side-panel detail (L165) as JSON. */
export async function jiraInfo(ctx: SourceCtx, key: string): Promise<Record<string, unknown>> {
  if (typeof key !== "string" || !KEY_RE.test(key)) throw dashboardInvalid("Not an issue key.");
  const conn = await ctx.connection("jira");
  const ids = await fieldIds(ctx, conn);
  const [raw] = await search(ctx, conn, `key = ${key}`, infoFields(ids.points, ids.sprint), 1);
  if (!raw) throw dashboardNotFound("The issue was not found.");
  return { ...mapInfo(raw, conn.baseUrl, ids.points, ids.sprint) };
}

const issuesSource: DashboardSource<{ jql: string; max: number; columns: string[] }, IssuesData> = {
  id: "jira-issues",
  fields: ISSUES_FIELDS,
  connections: ["jira"],
  notifies: true,
  ttl: (c) => refreshMs((c as { refreshMin?: unknown }).refreshMin),
  actions: { info: (payload, _config, ctx) => jiraInfo(ctx, String(((payload ?? {}) as Record<string, unknown>).key ?? "")) },
  async fetch({ jql, max, columns }, ctx) {
    needJql(jql);
    const conn = await ctx.connection("jira");
    const ids = columns.includes("sprint") ? await fieldIds(ctx, conn) : {};
    const raw = await search(ctx, conn, jql, requestFields(columns, ids), max);
    const issues = raw.map((r) => mapJiraIssue(r, conn.baseUrl, ids));
    ctx.changes(issues, {
      key: (i) => i.key,
      sig: (i) => `${i.status}|${i.assignee}`,
      title: "Jira issues",
      line: (i) => `${i.key}: ${i.summary} (${i.status})`,
      url: (i) => i.url,
      panel: "jira-issues",
    });
    return { issues };
  },
};

const countSource: DashboardSource<{ jql: string; display: string; notify: boolean }, CountData> = {
  id: "jira-count",
  fields: COUNT_FIELDS,
  connections: ["jira"],
  notifies: true,
  ttl: (c) => refreshMs((c as { refreshMin?: unknown }).refreshMin),
  async fetch({ jql, display, notify }, ctx) {
    needJql(jql);
    const conn = await ctx.connection("jira");
    const total = await count(ctx, conn, jql);
    if (notify === true) {
      ctx.changes([total], { key: () => "count", sig: (n) => String(n), title: "Jira count", line: (n) => `Count: ${n}`, panel: "jira-count" });
    }
    if (display !== "status" && display !== "assignee" && display !== "priority") return { total, slices: [] };
    const raw = await search(ctx, conn, jql, requestFields([display]), BREAKDOWN_CAP);
    const slices = breakdown(raw.map((r) => mapJiraIssue(r, conn.baseUrl)), display);
    return raw.length < total ? { total, slices, sampled: raw.length } : { total, slices };
  },
};

const sprintSource: DashboardSource<{ boardId: number; columns: string[] }, SprintData | null> = {
  id: "jira-sprint",
  fields: SPRINT_FIELDS,
  connections: ["jira"],
  notifies: true,
  ttl: (c) => refreshMs((c as { refreshMin?: unknown }).refreshMin),
  async fetch({ boardId, columns }, ctx) {
    if (!boardId) throw sourceError("not-configured", "No board is set.");
    const conn = await ctx.connection("jira");
    const sprints = await agile(ctx, conn, `/board/${boardId}/sprint?state=active`);
    const sprint = (sprints.values ?? [])[0];
    if (!sprint) return null;
    const ids = await fieldIds(ctx, conn);
    const wanted = requestFields(columns, ids);
    const raw: Record<string, any>[] = [];
    for (let startAt = 0; startAt < SPRINT_CAP; ) {
      const q = new URLSearchParams({ startAt: String(startAt), maxResults: "100", fields: wanted.join(",") });
      const res = await agile(ctx, conn, `/sprint/${sprint.id}/issue?${q}`);
      const page = (res.issues ?? []) as Record<string, any>[];
      raw.push(...page);
      startAt += page.length;
      if (page.length === 0 || startAt >= Number(res.total ?? 0)) break;
    }
    const data = mapSprint(sprint, raw.map((r) => mapJiraIssue(r, conn.baseUrl, ids)), ctx.now());
    const placed = (list: JiraIssue[], column: string) => list.map((issue) => ({ issue, column }));
    ctx.changes([...placed(data.todo, "To do"), ...placed(data.doing, "In progress"), ...placed(data.finished, "Done")], {
      key: (p) => p.issue.key,
      sig: (p) => p.column,
      title: `Sprint ${data.name}`,
      line: (p) => `${p.issue.key}: ${p.issue.summary} (${p.column})`,
      url: (p) => p.issue.url,
      panel: "jira-sprint",
    });
    return data;
  },
};

const filtersSource: DashboardSource = {
  id: "jira-filters",
  fields: [],
  connections: ["jira"],
  actions: {
    async "jira-filters"(_payload, _config, ctx: SourceCtx) {
      try {
        const conn = await ctx.connection("jira");
        const raw = (await apiGet(ctx, conn, "/filter/favourite")) as { id?: string | number; name?: string }[];
        const favourites = (Array.isArray(raw) ? raw : []).flatMap((f) => (f.id !== undefined ? [{ value: `filter = ${f.id}`, label: f.name ?? String(f.id) }] : []));
        return [...favourites, ...JQL_PRESETS];
      } catch {
        return [];
      }
    },
  },
};

const boardsSource: DashboardSource = {
  id: "jira-boards",
  fields: [],
  connections: ["jira"],
  actions: {
    async "jira-boards"(_payload, _config, ctx: SourceCtx) {
      try {
        const conn = await ctx.connection("jira");
        const res = await agile(ctx, conn, "/board?maxResults=100");
        return ((res.values ?? []) as { id?: number; name?: string }[]).flatMap((b) => (b.id ? [{ value: String(b.id), label: b.name ?? String(b.id) }] : []));
      } catch {
        return [];
      }
    },
  },
};

export const jiraSources = (): DashboardSource[] => [issuesSource, countSource, sprintSource, filtersSource, boardsSource];

export const jiraKinds = (): PanelKind[] => [
  { id: "jira-issues", category: "jira", size: { w: 6, h: 14, minW: 2, minH: 6 }, fields: ISSUES_FIELDS, source: "jira-issues" },
  { id: "jira-count", category: "jira", size: { w: 4, h: 8, minW: 2, minH: 4 }, fields: COUNT_FIELDS, source: "jira-count" },
  { id: "jira-sprint", category: "jira", size: { w: 10, h: 14, minW: 2, minH: 8 }, fields: SPRINT_FIELDS, source: "jira-sprint" },
];
