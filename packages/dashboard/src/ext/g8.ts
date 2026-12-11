// g8: GitHub tracked PRs, PR and RC detail, PR pool. Spec: dashboard.md L106, L118-121, L60-61.
// OLD: kedalion/packages/view-grid/src/panels/github/{tracked,bot,rc,threads}.ts, server.ts L79-108, L340-535. Code goes in ../github-tracked/.
import { notImplemented } from "../skeleton";
import type { DashboardSource, PanelKind, ResolvedConnection, SourceAction, SourceCtx } from "../types";
import type { CheckDetail } from "./g6";

export interface TrackedPr {
  owner: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  branch: string;
  labels: string[];
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  changesRequested: boolean;
  checks: { state: "none" | "failed" | "pending" | "passed"; passed: number; total: number; details: CheckDetail[] };
  ready: boolean;
  rc: boolean;
  scope?: "mine" | "review" | "tracked";
}

export function githubTrackedSources(): DashboardSource[] {
  return notImplemented("g8");
}
export function githubTrackedKinds(): PanelKind[] {
  return notImplemented("g8");
}
/** `pr` and `rc`: payload `{repo: "owner/name", number}`. g19 adds them to `github-prs`, g12 to `tickets`. */
export function githubPrActions(): { pr: SourceAction; rc: SourceAction } {
  return notImplemented("g8");
}
/** My open PRs, review-requested, tracked refs and, per ticket key, any PR found by search; a failed key search is silent. */
export function prPool(_ctx: SourceCtx, _conn: ResolvedConnection, _keys: readonly string[], _opts: { readyLabel: readonly string[] }): Promise<TrackedPr[]> {
  return notImplemented("g8");
}
