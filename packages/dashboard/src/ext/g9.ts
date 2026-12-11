// g9: Jira. Spec: dashboard.md L127-143, L165, L171 (project keys). OLD: kedalion/packages/view-grid/src/panels/jira/{client,map,server}.ts,
// panels/tickets/jira-info.ts. Code goes in ../jira/.
import { notImplemented } from "../skeleton";
import type { DashboardSource, PanelKind, ResolvedConnection, SourceCtx } from "../types";

/** Raw Jira issue as the search returns it (`fields` by id). */
export interface JiraRawIssue {
  key: string;
  fields: Record<string, any>;
}
export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  tone: "neutral" | "info" | "ok";
  type: string;
  priority: string;
  assignee: string;
  reporter: string;
  updated: string;
  due: string;
  sprint: string;
  points: number | null;
  url: string;
}
/** Key search of L136: chunks, v2 retry, halving, bad keys remembered; rejects only when every chunk failed. */
export function jiraSearchKeys(_ctx: SourceCtx, _conn: ResolvedConnection, _keys: readonly string[], _fields: readonly string[]): Promise<JiraRawIssue[]> {
  return notImplemented("g9");
}
/** Side-panel detail (L165) as JSON; `Not an issue key.` / `The issue was not found.`. */
export function jiraInfo(_ctx: SourceCtx, _key: string): Promise<Record<string, unknown>> {
  return notImplemented("g9");
}
/** Issue item of a raw issue (custom field ids looked up by the caller are optional). */
export function mapJiraIssue(_raw: JiraRawIssue, _baseUrl: string, _ids?: { points?: string; sprint?: string }): JiraIssue {
  return notImplemented("g9");
}
/** Project keys, cached 10 min per connection; [] without a connection or on failure. */
export function jiraProjectKeys(_ctx: SourceCtx): Promise<string[]> {
  return notImplemented("g9");
}
/** `jira-issues` (action `info`), `jira-count`, `jira-sprint`, option sources `jira-filters`, `jira-boards`. */
export function jiraSources(): DashboardSource[] {
  return notImplemented("g9");
}
export function jiraKinds(): PanelKind[] {
  return notImplemented("g9");
}
