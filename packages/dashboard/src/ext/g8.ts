// g8: GitHub tracked PRs, PR and RC detail, PR pool. Spec: dashboard.md L106, L118-121, L60-61. Code lives in ../github-tracked/.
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

export { githubTrackedSources, githubTrackedKinds } from "../github-tracked/source";
/** `pr` and `rc`: payload `{repo: "owner/name", number}`. g19 adds them to `github-prs`, g12 to `tickets`. */
export { githubPrActions, fetchPrExtra, type PrExtra } from "../github-tracked/detail";
/** My open PRs, review-requested, tracked refs and, per ticket key, any PR found by search; a failed key search is silent. */
export { prPool, resetPoolCache } from "../github-tracked/pool";
export { parseTrackedPrRef, MAX_TRACKED, type PrRef } from "../github-tracked/refs";
