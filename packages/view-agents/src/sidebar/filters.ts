import type { AgentSessionView, AgentStatus } from "@kedalion/contract/agents";

/** Status filter buckets (agents-ui.md § Filters and search): done is its own bucket, apart from waiting. */
export type Bucket = "running" | "waiting" | "done" | "idle" | "error" | "stopped";
export const BUCKETS: readonly Bucket[] = ["running", "waiting", "done", "idle", "error", "stopped"];

/** Keys typed in the list or search box. `@` selects waiting (needs-you). */
export const STATUS_KEYS: Readonly<Record<string, Bucket>> = { "!": "running", "@": "waiting", "#": "idle", "&": "error", "~": "stopped" };
export const KEY_OF: Readonly<Record<Bucket, string>> = { running: "!", waiting: "@", done: "", idle: "#", error: "&", stopped: "~" };

const BUCKET_OF: Record<AgentStatus, Bucket> = {
  running: "running",
  starting: "running",
  "needs-you": "waiting",
  done: "done",
  idle: "idle",
  error: "error",
  exited: "error",
  stopped: "stopped",
};

export const bucketOf = (s: Pick<AgentSessionView, "status">): Bucket => BUCKET_OF[s.status] ?? "stopped";

/** Time filter on `updatedAt`; `*` cycles them in this order. */
export type TimeMode = "all" | "today" | "3d" | "7d";
export const TIME_MODES: readonly TimeMode[] = ["all", "today", "3d", "7d"];

export interface Filters {
  status: ReadonlySet<Bucket>;
  time: TimeMode;
}

export const noFilters = (): Filters => ({ status: new Set(), time: "all" });

export const filterCount = (f: Filters): number => f.status.size + (f.time === "all" ? 0 : 1);

export function toggleStatus(f: Filters, b: Bucket): Filters {
  const status = new Set(f.status);
  if (!status.delete(b)) status.add(b);
  return { ...f, status };
}

export const nextTime = (f: Filters): Filters => ({ ...f, time: TIME_MODES[(TIME_MODES.indexOf(f.time) + 1) % TIME_MODES.length]! });

const HOUR = 3_600_000;

/** Earliest `updatedAt` the mode keeps (ms); undefined for all time. Today = since local midnight. */
export function timeCutoff(mode: TimeMode, now: number): number | undefined {
  if (mode === "3d") return now - 72 * HOUR;
  if (mode === "7d") return now - 168 * HOUR;
  if (mode !== "today") return undefined;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The search box text split into mode, optional status bucket and needle. */
export interface ParsedQuery {
  full: boolean;
  status?: Bucket;
  needle: string;
}

/** A leading `?` (full text) and at most one status key may come in either order (`?@foo`, `@?foo`); the trimmed rest is the needle. */
export function parseQuery(raw: string): ParsedQuery {
  let rest = raw.trimStart();
  let full = false;
  let status: Bucket | undefined;
  for (let i = 0; i < 2; i++) {
    const c = rest[0] ?? "";
    if (c === "?" && !full) full = true;
    else if (status === undefined && STATUS_KEYS[c]) status = STATUS_KEYS[c];
    else break;
    rest = rest.slice(1);
  }
  return { full, ...(status ? { status } : {}), needle: rest.trim() };
}

/** The filters with the query's status key merged in (OR within the set). */
export function effectiveFilters(f: Filters, q: ParsedQuery): Filters {
  if (!q.status || f.status.has(q.status)) return f;
  return { ...f, status: new Set([...f.status, q.status]) };
}

/** Indices of `needle` as a case-insensitive subsequence of `text`; null when it does not match. Empty needle matches with no marks. */
export function fuzzyMatch(text: string, needle: string): number[] | null {
  const hay = text.toLowerCase();
  const n = needle.toLowerCase();
  const at: number[] = [];
  let from = 0;
  for (const ch of n) {
    const i = hay.indexOf(ch, from);
    if (i < 0) return null;
    at.push(i);
    from = i + 1;
  }
  return at;
}

export const nameOf = (s: AgentSessionView): string => s.name || s.title || s.firstPrompt || s.displayName || "";

export type SearchStatus = "idle" | "searching" | "done" | "failed";

export interface FilterInput {
  sessions: readonly AgentSessionView[];
  filters: Filters;
  query: string;
  now: number;
  /** Stream hits of a full-text search for the current needle. */
  hits?: ReadonlyMap<string, string>;
}

export interface FilterResult {
  /** Null when no search text and no filter is on (nothing is hidden). */
  ids: Set<string> | null;
  snippets: Map<string, string>;
  parsed: ParsedQuery;
  filters: Filters;
}

/** Status AND time AND search over the session list. Fuzzy over the display name, or full text over the stream hits. */
export function filterSessions(input: FilterInput): FilterResult {
  const parsed = parseQuery(input.query);
  const filters = effectiveFilters(input.filters, parsed);
  const cut = timeCutoff(filters.time, input.now);
  const active = filters.status.size > 0 || cut !== undefined || parsed.needle !== "";
  const snippets = new Map<string, string>();
  if (!active) return { ids: null, snippets, parsed, filters };
  const ids = new Set<string>();
  for (const s of input.sessions) {
    if (s.archived) continue;
    if (filters.status.size && !filters.status.has(bucketOf(s))) continue;
    if (cut !== undefined && s.updatedAt < cut) continue;
    if (parsed.needle) {
      if (parsed.full) {
        const snip = input.hits?.get(s.id);
        if (snip === undefined) continue;
        snippets.set(s.id, snip);
      } else if (!fuzzyMatch(nameOf(s), parsed.needle)) continue;
    }
    ids.add(s.id);
  }
  return { ids, snippets, parsed, filters };
}

export type BucketCounts = Record<Bucket, number>;

export function bucketCounts(sessions: readonly AgentSessionView[]): BucketCounts {
  const c: BucketCounts = { running: 0, waiting: 0, done: 0, idle: 0, error: 0, stopped: 0 };
  for (const s of sessions) if (!s.archived) c[bucketOf(s)]++;
  return c;
}

export const archivedCount = (sessions: readonly AgentSessionView[]): number => sessions.filter((s) => s.archived).length;

/** The status filters the menu lists: only those with a count above 0 or turned on. */
export const listedBuckets = (counts: BucketCounts, f: Filters): Bucket[] => BUCKETS.filter((b) => counts[b] > 0 || f.status.has(b));

export interface TitleModes {
  selected?: number;
  filtered?: boolean;
  actionable?: boolean;
  activeOnTop?: boolean;
}

export interface TitleLabels {
  selected(count: number): string;
  filtered: string;
  actionable: string;
  activeOnTop: string;
}

/** `· ` + the active modes joined by ` · `, in spec order; empty when none. */
export function titleNote(m: TitleModes, l: TitleLabels): string {
  const parts: string[] = [];
  if (m.selected) parts.push(l.selected(m.selected));
  if (m.filtered) parts.push(l.filtered);
  if (m.actionable) parts.push(l.actionable);
  if (m.activeOnTop) parts.push(l.activeOnTop);
  return parts.length ? `· ${parts.join(" · ")}` : "";
}
