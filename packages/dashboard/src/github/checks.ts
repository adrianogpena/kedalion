export type CheckState = "failure" | "pending" | "neutral" | "success";

export interface CheckDetail {
  name: string;
  state: CheckState;
  url: string;
  workflow?: string;
  startedAt?: string;
  completedAt?: string;
  /** When a waiting check was created (its suite or status), for how long it has waited. */
  queuedAt?: string;
  /** Pending but not started: queued, waiting for a runner or approval, or a status not reported yet. */
  waiting?: boolean;
  /** Output title or description, first line of the summary otherwise. */
  note?: string;
}

export interface ContextNode {
  __typename?: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  detailsUrl?: string | null;
  context?: string;
  state?: string;
  targetUrl?: string | null;
  description?: string | null;
  title?: string | null;
  summary?: string | null;
  createdAt?: string | null;
  checkSuite?: { createdAt?: string | null; workflowRun?: { workflow?: { name?: string } | null } | null } | null;
}

export interface Rollup {
  state?: string;
  contexts?: { nodes?: (ContextNode | null)[] };
}

export interface CheckSummary {
  state: "none" | "failed" | "pending" | "passed";
  passed: number;
  total: number;
  details: CheckDetail[];
}

const ORDER: Record<CheckState, number> = { failure: 0, pending: 1, neutral: 2, success: 3 };

/** The url when it is http(s), else "" (third-party links must never be javascript: or similar). */
export const safeHttpUrl = (url: string | null | undefined): string => (url && /^https?:\/\//i.test(url) ? url : "");

const isStatus = (n: ContextNode): boolean => n.__typename === "StatusContext" || (n.context !== undefined && n.name === undefined);

/** Latest run per check name, commit statuses merged in, sorted failures first. */
export function summarizeChecks(nodes: readonly ContextNode[] | undefined): CheckSummary {
  const latest = new Map<string, { node: ContextNode; at: string }>();
  const details: CheckDetail[] = [];
  for (const node of nodes ?? []) {
    if (isStatus(node)) continue;
    const name = node.name ?? "";
    const at = node.completedAt ?? node.startedAt ?? "";
    const prev = latest.get(name);
    if (!prev || at > prev.at) latest.set(name, { node, at });
  }
  for (const [name, { node }] of latest) {
    let state: CheckState;
    if (node.status !== "COMPLETED") state = "pending";
    else if (node.conclusion === "SUCCESS") state = "success";
    else if (node.conclusion === "NEUTRAL" || node.conclusion === "SKIPPED") state = "neutral";
    else state = "failure";
    const note = node.title || (node.summary ?? "").split("\n").find((l) => l.trim()) || "";
    details.push({
      name,
      state,
      url: safeHttpUrl(node.detailsUrl),
      workflow: node.checkSuite?.workflowRun?.workflow?.name ?? "",
      startedAt: node.startedAt ?? "",
      completedAt: node.completedAt ?? "",
      ...(state === "pending" && node.status !== "IN_PROGRESS" ? { waiting: true, queuedAt: node.checkSuite?.createdAt ?? "" } : {}),
      note,
    });
  }
  for (const node of nodes ?? []) {
    if (!isStatus(node)) continue;
    const state: CheckState = node.state === "SUCCESS" ? "success" : node.state === "PENDING" || node.state === "EXPECTED" ? "pending" : "failure";
    details.push({
      name: node.context ?? "",
      state,
      url: safeHttpUrl(node.targetUrl),
      ...(state === "pending" ? { waiting: true, queuedAt: node.createdAt ?? "" } : {}),
      note: node.description ?? "",
    });
  }
  for (const d of details) {
    const m = /^(.+?) \/ (.+)$/.exec(d.name);
    if (m && m[1] === m[2]) d.name = m[1]!;
  }
  details.sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name));
  const passed = details.filter((d) => d.state === "success" || d.state === "neutral").length;
  const state = !details.length ? "none" : details.some((d) => d.state === "failure") ? "failed" : details.some((d) => d.state === "pending") ? "pending" : "passed";
  return { state, passed, total: details.length, details };
}
