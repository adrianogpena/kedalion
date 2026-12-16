export type Stage = "ok" | "warn" | "fail" | "pending" | "none";

export interface Ticket {
  id: string;
  key: string;
  description: string;
  reference?: string;
  status: string;
  autoMove: boolean | null;
  podLinks: string[];
  aliases: string[];
  order?: number;
  movedAt?: number;
  autoMovedAt?: number;
  jiraMuted?: string;
}

export interface LinkPr {
  owner: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  branch: string;
  checks: { state: string };
}

export interface LinkPod {
  cluster?: string;
  context: string;
  namespace: string;
  name: string;
  healthy: boolean;
  status?: string;
}

export interface Link {
  prs: LinkPr[];
  autoPods: LinkPod[];
  manualPods: LinkPod[];
  branches: string[];
  stages: { branch: Stage; pr: Stage; pods: Stage };
}

export interface Unlinked {
  key: string;
  scopes: string[];
  prs: LinkPr[];
  pods: LinkPod[];
}

export interface Drift {
  expected: string;
  direction: "ahead" | "behind";
  muted?: boolean;
}

export interface JiraInfo {
  status?: string;
  priority?: string;
  assignee?: string;
}

export interface TicketsData {
  statuses: string[];
  tickets: Ticket[];
  links: Record<string, Link>;
  unlinked: Unlinked[];
  ignored: string[];
  pods: LinkPod[];
  jira: Record<string, JiraInfo>;
  jiraBaseUrl: string;
  drift: Record<string, Drift>;
  prError?: boolean;
}

/** What the board hands the side panel. */
export interface TicketArg {
  id: string;
  data: TicketsData;
}

export const EMPTY_LINK: Link = { prs: [], autoPods: [], manualPods: [], branches: [], stages: { branch: "none", pr: "none", pods: "none" } };

export const HOUR = 3600e3;

export function columnOf(t: Ticket, statuses: readonly string[]): string {
  return statuses.includes(t.status) ? t.status : (statuses[0] ?? t.status);
}

export function sortedTickets(tickets: readonly Ticket[]): Ticket[] {
  return [...tickets].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function byColumn(data: TicketsData): Map<string, Ticket[]> {
  const out = new Map<string, Ticket[]>(data.statuses.map((c) => [c, []]));
  for (const t of sortedTickets(data.tickets)) out.get(columnOf(t, data.statuses))?.push(t);
  return out;
}

export const recentlyAutoMoved = (t: Ticket, now = Date.now()): boolean => !!t.autoMovedAt && now - t.autoMovedAt < HOUR;

export const effectiveAutoMove = (t: Ticket, boardDefault: boolean): boolean => t.autoMove ?? boardDefault;

/** `<context>/<namespace>/<workload>`: the pod name without the generated tail. */
export function podId(p: LinkPod): string {
  const workload = p.name.replace(/-[a-z0-9]{5,10}-[a-z0-9]{5}$/, "").replace(/-\d+$/, "");
  return `${p.context}/${p.namespace}/${workload}`;
}

export function parseAliases(text: string): string[] {
  return [...new Set(text.split(/[,\s]+/).map((x) => x.toUpperCase()).filter((x) => /^[A-Z][A-Z0-9_]*-\d+$/.test(x)))].slice(0, 50);
}

/** Chip tone of a PR, from its state alone, as the GitHub panels do: merged ok, closed neutral (""), open info. Only a failed check on an open PR overrides it. */
export const prTone = (p: LinkPr): string => (p.state === "merged" ? "ok" : p.state === "closed" ? "" : p.checks.state === "failed" ? "crit" : "info");

/** The server's `move` on the local copy, so the board shows it before the slow refetch (Jira, GitHub) answers. */
export function moveLocal(data: TicketsData, id: string, status: string, index: number, now = Date.now()): void {
  const all = sortedTickets(data.tickets);
  const t = all.find((x) => x.id === id);
  if (!t) return;
  const rest = all.filter((x) => x.id !== id);
  if (t.status !== status) t.movedAt = now;
  t.status = status;
  const inColumn = rest.filter((x) => x.status === status);
  const before = inColumn[Math.max(0, Math.min(index, inColumn.length))];
  const last = inColumn[inColumn.length - 1];
  rest.splice(before ? rest.indexOf(before) : last ? rest.indexOf(last) + 1 : rest.length, 0, t);
  rest.forEach((x, i) => {
    x.order = i;
  });
  data.tickets = rest;
}

export function removeLocal(data: TicketsData, ids: readonly string[]): void {
  data.tickets = data.tickets.filter((t) => !ids.includes(t.id));
}
