/** Shapes of the GitHub sources' fetch results (mirrors packages/dashboard/src/github*, kept local: web code imports no server package). */
export interface CheckDetail {
  name: string;
  state: "failure" | "pending" | "neutral" | "success";
  url?: string;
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
  ci: "pass" | "fail" | "pending" | "policy" | "none";
  failing: string[];
  ticket: string;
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

export interface IssueItem {
  id: string;
  number: number;
  title: string;
  url: string;
  repo: string;
  author: string;
  state: string;
  labels: string[];
  assignees: string[];
  comments: number;
  milestone: string;
  updatedAt: string;
}

export interface RunItem {
  id: string;
  title: string;
  workflow: string;
  url: string;
  status: "success" | "failure" | "in_progress" | "queued" | "cancelled" | "other";
  branch: string;
  event: string;
  actor: string;
  durationMs: number;
  updatedAt: string;
}

export interface NotificationItem {
  id: string;
  title: string;
  url: string;
  repo: string;
  reason: string;
  type: string;
  updatedAt: string;
}

export interface ReleaseItem {
  id: string;
  tag: string;
  name: string;
  url: string;
  prerelease: boolean;
  publishedAt: string;
}

export interface RepoStats {
  url: string;
  stars: number;
  forks: number;
  issues: number;
  prs: number;
  watchers: number;
  pushedAt: string;
  defaultBranch: string;
  ci: "pass" | "fail" | "pending" | "none";
}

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
  checks: { state: "none" | "failed" | "pending" | "passed"; passed: number; total: number };
  ready: boolean;
  rc: boolean;
}

export interface RcInfo {
  modules: { name: string; steps: string[]; builds: { date: string; version: string | null; failed: boolean; steps: Record<string, "ok" | "fail" | "none"> }[] }[];
  warnings: string[];
}

export interface PrExtra {
  rc: RcInfo | null;
  bot: { source: string; updatedAt: string; url: string; lines: string[] }[];
  threads: { items: { author: string; body: string; path: string; line: number | null; url: string }[]; more: number };
}

/** The `pr` side panel's argument: an already fetched item, or a reference to fetch with the `pr` action. */
export interface PrSideArg {
  item?: PrItem;
  repo?: string;
  number?: number;
  /** What the opening panel already knows; shown while loading and when the fetch fails. */
  basic?: { title: string; url: string; state: string; draft: boolean; branch: string; checks: string };
}

export interface IssueSideArg {
  item: IssueItem;
}

export interface JiraSideArg {
  key: string;
}
