// g9: Jira. Spec: dashboard.md L127-143, L165, L171 (project keys). Code is in ../jira/.
import { searchKeys, resetJiraCaches } from "../jira/client";
import type { JiraRawIssue } from "../jira/map";
import type { ResolvedConnection, SourceCtx } from "../types";

export type { JiraRawIssue, JiraIssue } from "../jira/map";
export { mapJiraIssue } from "../jira/map";
export { formatDuration, formatAge, isOverdue, type JiraInfo } from "../jira/info";
export { jiraInfo, jiraProjectKeys, jiraSources, jiraKinds } from "../jira/sources";
export { resetJiraCaches };

/** Key search of L136: chunks, v2 retry, halving, bad keys remembered; rejects only when every chunk failed. */
export function jiraSearchKeys(ctx: SourceCtx, conn: ResolvedConnection, keys: readonly string[], fields: readonly string[]): Promise<JiraRawIssue[]> {
  return searchKeys(ctx, conn, keys, fields);
}
