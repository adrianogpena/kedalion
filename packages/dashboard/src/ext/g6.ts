// g6: GitHub client, PR and issue lists. Spec: dashboard.md L87-91, L95-101, L108-114, L58-63 (settings).
// OLD: kedalion/packages/view-grid/src/panels/github/{client,limit,map}.ts, server.ts L16-76, L110-240. Code goes in ../github/.
import { notImplemented } from "../skeleton";
import type { DashboardSource, PanelKind, ResolvedConnection, SourceCtx } from "../types";

export type CiState = "pass" | "fail" | "pending" | "policy" | "none";

export interface CheckDetail {
  name: string;
  state: "failure" | "pending" | "neutral" | "success";
  url: string;
  workflow?: string;
  startedAt?: string;
  completedAt?: string;
  queuedAt?: string;
  waiting?: boolean;
  note?: string;
}

export interface PrItem {
  id: string;
  number: number;
  title: string;
  url: string;
  repo: string;
  author: string;
  draft: boolean;
  state: string;
  branch: string;
  labels: string[];
  review: "approved" | "changes" | "required" | "none";
  ci: CiState;
  failing: string[];
  ticket: string;
  /** The ticket key is on the Tickets board; true when the board cannot be read. */
  linked: boolean;
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  files: number;
  conflicts: boolean;
  merge: "blocked" | "ready" | "none";
  threads: number;
  comments: number;
  base: string;
  autoMerge: boolean;
  checks: { passed: number; failed: number; pending: number; total: number };
  checkList: CheckDetail[];
  approvals: { current: string[]; outdated: string[] };
}

/** GraphQL with call sharing (30 s); GraphQL `errors` without data -> upstream. */
export function githubGraphql<T>(_ctx: SourceCtx, _conn: ResolvedConnection, _query: string, _vars: Record<string, unknown>): Promise<T> {
  return notImplemented("g6");
}
/** REST GET with ETag; `path` has no leading slash. */
export function githubRest<T>(_ctx: SourceCtx, _conn: ResolvedConnection, _path: string): Promise<T> {
  return notImplemented("g6");
}
/** Adaptive interval of L89 per base URL; undefined = none. */
export function rateSuggestion(_baseUrl: string, _rate: { remaining: number; limit: number } | null | undefined, _baseMs: number): number | undefined {
  return notImplemented("g6");
}
/** One PR with full detail; undefined when it does not exist. */
export function fetchPrItem(_ctx: SourceCtx, _conn: ResolvedConnection, _repo: string, _number: number, _ticketPattern: string): Promise<PrItem | undefined> {
  return notImplemented("g6");
}
/** `owner/name` or an `source-not-configured` error "Set a repository as owner/name.". */
export function needRepo(_repo: string): string {
  return notImplemented("g6");
}
/** `github-prs` (without its `pr`/`rc` actions, g8), `github-pr-query`, `github-issues`. */
export function githubListSources(): DashboardSource[] {
  return notImplemented("g6");
}
export function githubListKinds(): PanelKind[] {
  return notImplemented("g6");
}
