import { sprintName, statusTone, personName, browseUrl, type StatusTone } from "./map";

type Raw = Record<string, any>;

export interface JiraLinkedIssue {
  /** The link phrase seen from this ticket, e.g. "is blocked by". */
  label: string;
  key: string;
  summary: string;
  status: string;
  blocker: boolean;
}

export interface JiraSubtask {
  key: string;
  summary: string;
  status: string;
  tone: StatusTone;
}

export interface JiraComment {
  author: string;
  created: string;
  /** An Atlassian document (API v3) or a string (API v2). */
  body: unknown;
}

export interface JiraInfo {
  key: string;
  summary: string;
  status: string;
  tone: StatusTone;
  type: string;
  priority: string;
  assignee: string;
  reporter: string;
  parent: string;
  labels: string[];
  fixVersions: string[];
  components: string[];
  links: JiraLinkedIssue[];
  points: number | null;
  /** Seconds; null when unset or 0. */
  originalEstimate: number | null;
  remainingEstimate: number | null;
  timeSpent: number | null;
  updated: string;
  created: string;
  due: string;
  sprint: string;
  /** An Atlassian document (API v3) or a string (API v2); empty when unset. */
  description: unknown;
  subtasks: JiraSubtask[];
  statusSince: string;
  lastComment: JiraComment | null;
  url: string;
}

/** The Jira fields the side panel reads. */
export function infoFields(pointsId?: string, sprintId?: string): string[] {
  const out = ["reporter", "description", "components", "subtasks", "statuscategorychangedate", "summary", "status", "issuetype", "priority", "assignee", "parent", "labels", "fixVersions", "issuelinks", "comment", "created", "updated", "duedate", "timeoriginalestimate", "timeestimate", "timespent"];
  if (pointsId) out.push(pointsId);
  if (sprintId) out.push(sprintId);
  return out;
}

const seconds = (v: unknown): number | null => (typeof v === "number" && v > 0 ? v : null);

function linked(link: Raw): JiraLinkedIssue | null {
  const inward = link.inwardIssue as Raw | undefined;
  const issue = inward ?? (link.outwardIssue as Raw | undefined);
  if (!issue) return null;
  const label = String((inward ? link.type?.inward : link.type?.outward) ?? link.type?.name ?? "");
  return {
    label,
    key: String(issue.key ?? ""),
    summary: String(issue.fields?.summary ?? ""),
    status: String(issue.fields?.status?.name ?? ""),
    blocker: !!inward && /blocked by/i.test(label),
  };
}

/** One search result (either API version) as the side panel shows it. */
export function mapInfo(raw: Raw, baseUrl = "", pointsId?: string, sprintId?: string): JiraInfo {
  const f: Raw = raw.fields ?? {};
  const parent = f.parent;
  const comments: Raw[] = Array.isArray(f.comment?.comments) ? f.comment.comments : [];
  const last = comments[comments.length - 1];
  const points = pointsId ? f[pointsId] : undefined;
  const links = (Array.isArray(f.issuelinks) ? (f.issuelinks as Raw[]) : []).flatMap((l) => linked(l) ?? []);
  const key = String(raw.key ?? "");
  return {
    key,
    summary: String(f.summary ?? ""),
    status: String(f.status?.name ?? ""),
    tone: statusTone(f.status?.statusCategory?.key),
    type: String(f.issuetype?.name ?? ""),
    priority: String(f.priority?.name ?? ""),
    assignee: personName(f.assignee),
    reporter: personName(f.reporter),
    parent: parent ? `${parent.key ?? ""} ${parent.fields?.summary ?? ""}`.trim() : "",
    labels: Array.isArray(f.labels) ? f.labels.map(String) : [],
    fixVersions: Array.isArray(f.fixVersions) ? (f.fixVersions as Raw[]).map((v) => String(v?.name ?? "")).filter(Boolean) : [],
    components: Array.isArray(f.components) ? (f.components as Raw[]).map((c) => String(c?.name ?? "")).filter(Boolean) : [],
    links: [...links.filter((l) => l.blocker), ...links.filter((l) => !l.blocker)],
    points: typeof points === "number" ? points : null,
    originalEstimate: seconds(f.timeoriginalestimate),
    remainingEstimate: seconds(f.timeestimate),
    timeSpent: seconds(f.timespent),
    updated: String(f.updated ?? ""),
    created: String(f.created ?? ""),
    due: String(f.duedate ?? ""),
    sprint: sprintId ? sprintName(f[sprintId]) : "",
    description: f.description ?? "",
    subtasks: (Array.isArray(f.subtasks) ? (f.subtasks as Raw[]) : []).map((t) => ({
      key: String(t?.key ?? ""),
      summary: String(t?.fields?.summary ?? ""),
      status: String(t?.fields?.status?.name ?? ""),
      tone: statusTone(t?.fields?.status?.statusCategory?.key),
    })),
    statusSince: String(f.statuscategorychangedate ?? ""),
    lastComment: last ? { author: personName(last.author), created: String(last.created ?? ""), body: last.body ?? "" } : null,
    url: baseUrl && key ? browseUrl(baseUrl, key) : "",
  };
}

/** Jira duration style: 8 hours a day, 5 days a week. */
export function formatDuration(totalSeconds: number): string {
  let minutes = Math.round(totalSeconds / 60);
  const parts: string[] = [];
  for (const [unit, size] of [["w", 2400], ["d", 480], ["h", 60], ["m", 1]] as const) {
    const n = Math.floor(minutes / size);
    if (n > 0) parts.push(`${n}${unit}`);
    minutes -= n * size;
  }
  return parts.join(" ") || "0m";
}

/** How long ago `iso` was, as `5h`, `12d`, `3mo` or `2y`; empty when `iso` is not a date. */
export function formatAge(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const hours = Math.max(0, Math.floor((now - t) / 3_600_000));
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 60) return `${days}d`;
  return days < 730 ? `${Math.floor(days / 30)}mo` : `${Math.floor(days / 365)}y`;
}

/** Whether a due date (YYYY-MM-DD) is before the current day and the ticket is not done. */
export function isOverdue(due: string, tone: StatusTone, now: number): boolean {
  if (!due || tone === "ok") return false;
  const end = Date.parse(`${due}T23:59:59`);
  return Number.isFinite(end) && end < now;
}
