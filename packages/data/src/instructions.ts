import type { DataStore } from "@kedalion/contract/data-store";

const BASE = `Kedalion's data tools: run SQL on the user's saved Oracle connections, send HTTP requests from the Kedalion server and read Kubernetes data with kubectl, for debugging and tests. Output is compact text, capped; narrow it instead of asking for everything.

Discovery
- data_sources lists the SQL connections, REST environments and kube contexts (pass kind to list one). Never pick a connection, environment, context or namespace the user did not name, not even when only one is saved: use the one the user or the session context named (or the marked project or global default connection, for reads), otherwise ask the user first. Passwords and secret values are never shown.
- data_recent lists the SQL and HTTP calls this session already made; use it after a context compaction to recover what you ran and wrote.

SQL (sql_*)
- sql_schema (filter by table name) -> sql_table (indexes, constraints, DDL) -> sql_run. sql_explain shows a plan without running the statement.
- sql_run is read-only: SELECT and WITH only. Changes go only through sql_write, never to a database the user did not name in this conversation; pass expectRows whenever the row count is known. One statement per call, no trailing semicolon. Rows come as a tab-separated table; use maxRows, maxCell and fewer columns to keep it short.

REST (rest_*)
- rest_send takes method, url, headers, body, query, form, environment and vars. {{name}} is replaced from the environment, which you never pick yourself (secrets are used, never shown); {{$uuid}} {{$timestamp}} {{$isoTimestamp}} {{$randomInt}} are built in.
- Make rest_send a test with expectStatus, expectBody and expectJson: the result ends with ASSERT PASS or ASSERT FAIL (failure is an error).
- Long bodies are cut: use select (JSON path), grep, offset/limit, rest_body with the printed id, or saveTo.

Kubernetes (kube_*, read-only)
- Never pick the context or namespace yourself.
- kube_get lists or reads objects (select/grep narrow the output), kube_logs tails pod logs, kube_secret returns a Secret's decoded keys for test credentials; use the values, never repeat them in summaries or commits.

Rules: clean up what you changed (roll back test writes); never print secrets you happen to see.`;

/** The project-defaults paragraph for a project, or "" when it has none that still exist. */
export function defaultsParagraph(store: Pick<DataStore, "connections" | "environments" | "defaults">, projectId: string | null): string {
  if (!projectId) return "";
  const d = store.defaults.forProject(projectId);
  if (!d) return "";
  const items: string[] = [];
  const conn = d.connectionId ? store.connections.get(d.connectionId) : undefined;
  if (conn) items.push(`SQL connection ${conn.name}`);
  const env = d.environmentId ? store.environments.get(d.environmentId) : undefined;
  if (env) items.push(`REST environment ${env.name}`);
  if (d.kubeContext) items.push(`Kubernetes context ${d.kubeContext}${d.kubeNamespace ? `, namespace ${d.kubeNamespace}` : ""}`);
  if (items.length === 0) return "";
  return `This project's defaults, set by the user: ${items.join("; ")}. Use them for reads without asking. They are no permission to write to a database the user did not name in this conversation.`;
}

/** The `kedalion-data` instructions: the base text, then the defaults paragraph for a caller whose project has defaults. */
export function dataInstructions(store: Pick<DataStore, "connections" | "environments" | "defaults">, projectId: string | null): string {
  const parts = [BASE, defaultsParagraph(store, projectId)];
  const global = store.connections.getDefault?.();
  if (global) parts.push(`Default SQL connection, set by the user in Settings > Data: ${global.name}. SQL reads that name no connection use it; a write always needs the connection the user named.`);
  return parts.filter(Boolean).join("\n\n");
}
