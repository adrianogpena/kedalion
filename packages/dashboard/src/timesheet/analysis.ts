export const NO_TICKET = "(no ticket)";
export const IDLE_MINUTES = 15;

export interface DayCell {
  hours: number;
  commits: number;
}
export type DayTable = Record<string, Record<string, DayCell>>;

export interface Commit {
  day: string;
  ticket: string | null;
}

/** A scanner slot (claude, copilot) joined to the file facts of its session. */
export interface ScanSlot {
  /** Unix minute. */
  minute: number;
  /** Raw ticket context (branch text). */
  text: string;
  /** Session path, else the file: slots of one session share the fallback. */
  group: string;
  cwd: string | null;
  customTitle: string | null;
  aiTitle: string | null;
  /** Texts of the first typed prompts. */
  prompts: string[];
}

/** An imported day: hours as stored. */
export interface ImportSlot {
  minute: number;
  ticket: string;
  minutes: number;
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** `YYYY-MM-DD` in local time. */
export const localDay = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function parseDay(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y as number, (m as number) - 1, d as number);
}

export function addDays(day: string, n: number): string {
  const d = parseDay(day);
  d.setDate(d.getDate() + n);
  return localDay(d);
}

/** Monday to Friday of the week holding `now`, local time. */
export function weekBounds(now: Date): { monday: string; days: string[] } {
  const today = localDay(now);
  const monday = addDays(today, -((parseDay(today).getDay() + 6) % 7));
  return { monday, days: Array.from({ length: 5 }, (_, i) => addDays(monday, i)) };
}

/** Unix-minute range `[from, to)` covering the given local days (start of the first to start of the day after the last). */
export function minuteRange(days: readonly string[]): { from: number; to: number } {
  const first = days[0] as string;
  const last = days[days.length - 1] as string;
  return { from: Math.floor(parseDay(first).getTime() / 60_000), to: Math.floor(parseDay(addDays(last, 1)).getTime() / 60_000) };
}

export const dayOfMinute = (minute: number): string => localDay(new Date(minute * 60_000));

/** Finds a ticket key in text, case-insensitive, upper-cased; null when none or the pattern is invalid. */
export function makeTicketFinder(pattern: string): (text: string | null | undefined) => string | null {
  let re: RegExp;
  try {
    re = new RegExp(`\\b(${pattern})[a-zA-Z]?\\b`, "i");
  } catch {
    return () => null;
  }
  return (text) => {
    if (!text) return null;
    const m = re.exec(text);
    return m?.[1] ? m[1].toUpperCase() : null;
  };
}

const slashes = (p: string): string => p.replace(/\\/g, "/");

/** A Git Bash or WSL drive path (`/x/Source`, `/mnt/x/Source`) becomes `X:/Source`. */
export function normalizeRoot(root: string): string {
  const n = slashes(root.trim());
  const m = /^(?:\/mnt)?\/([a-zA-Z])(\/.*)?$/.exec(n);
  return m ? `${(m[1] as string).toUpperCase()}:${m[2] ?? "/"}` : n;
}

export const splitRoots = (text: string): string[] =>
  text.split(/\r?\n/).map((r) => r.trim()).filter(Boolean).map(normalizeRoot);

const trimEnd = (p: string): string => p.replace(/\/+$/, "").toLowerCase();

/** The cwd is a root or lies under one: whole path segments, case-insensitive, slashes unified. */
export function isTracked(cwd: string, roots: readonly string[]): boolean {
  const n = trimEnd(slashes(cwd));
  return roots.some((r) => {
    const root = trimEnd(slashes(r));
    return root !== "" && (n === root || n.startsWith(`${root}/`));
  });
}

/** A Copilot worktree `<root>/copilot-worktrees/<repo>/<slug>` collapses to `<root>/<repo>`. */
export function collapseCopilotWorktree(cwd: string): string {
  const n = slashes(cwd);
  const m = /^(.*)\/copilot-worktrees\/([^/]+)\/[^/]+\/?$/i.exec(n);
  return m ? `${m[1]}/${m[2]}` : n;
}

/** `VWDE` of `VWDE-123`. */
export const keyPrefix = (key: string): string => key.slice(0, key.lastIndexOf("-"));

type Finder = (text: string | null | undefined) => string | null;

/** Prefixes of the keys named on purpose: branches, custom titles, commit subjects, plus `extra` (board keys). */
export function knownPrefixes(slots: readonly ScanSlot[], commits: readonly Commit[], find: Finder, extra: Iterable<string> = []): Set<string> {
  const out = new Set<string>();
  const add = (k: string | null | undefined) => {
    if (k && k.includes("-")) out.add(keyPrefix(k).toUpperCase());
  };
  const seen = new Set<string>();
  for (const s of slots) {
    add(find(s.text));
    if (!seen.has(s.group)) {
      seen.add(s.group);
      add(find(s.customTitle));
    }
  }
  for (const c of commits) add(c.ticket);
  for (const e of extra) if (e) out.add(e.toUpperCase());
  return out;
}

export interface Rec {
  minute: number;
  ticket: string | null;
}

/** One ticket per scanner slot (or null). */
export function resolveSlots(slots: readonly ScanSlot[], known: ReadonlySet<string>, find: Finder): Rec[] {
  const groups = new Map<string, ScanSlot[]>();
  for (const s of slots) {
    const list = groups.get(s.group);
    if (list) list.push(s);
    else groups.set(s.group, [s]);
  }
  const fallbacks = new Map<string, string | null>();
  const ok = (k: string | null | undefined): string | null => (k && k.includes("-") && known.has(keyPrefix(k).toUpperCase()) ? k : null);
  for (const [group, list] of groups) {
    const counts = new Map<string, number>();
    for (const s of list) {
      const t = find(s.text);
      if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    let main: string | null = null;
    for (const [t, n] of counts) if (!main || n > (counts.get(main) as number)) main = t;
    const first = list[0] as ScanSlot;
    const prompt = first.prompts.map((p) => find(p)).find((k) => ok(k)) ?? null;
    const folder = first.cwd ? find(slashes(first.cwd).replace(/\/+$/, "").split("/").pop()) : null;
    fallbacks.set(group, find(first.customTitle) ?? main ?? ok(prompt) ?? ok(folder) ?? ok(find(first.aiTitle)));
  }
  return slots.map((s) => ({ minute: s.minute, ticket: find(s.text) ?? fallbacks.get(s.group) ?? null }));
}

const round2 = (n: number): number => Number(n.toFixed(2));

/**
 * Hours per ticket of one day on one timeline: sort by minute; each gap to the next distinct minute goes to the
 * ticket of the earlier slot when it is at most `idle` minutes; the last slot counts nothing; every ticket with a
 * slot has an entry, even at 0.
 */
export function dayHours(records: readonly Rec[], idle: number): Map<string, number> {
  const sorted = [...records].sort((a, b) => a.minute - b.minute);
  const mins = new Map<string, number>();
  for (const r of sorted) if (!mins.has(r.ticket ?? NO_TICKET)) mins.set(r.ticket ?? NO_TICKET, 0);
  const distinct: Rec[] = [];
  for (const r of sorted) if (distinct[distinct.length - 1]?.minute !== r.minute) distinct.push(r);
  distinct.forEach((r, i) => {
    const next = distinct[i + 1];
    if (!next) return;
    const gap = next.minute - r.minute;
    if (gap <= idle) {
      const key = r.ticket ?? NO_TICKET;
      mins.set(key, (mins.get(key) as number) + gap);
    }
  });
  return new Map([...mins].map(([t, m]) => [t, m / 60]));
}

/** Hours per day and ticket; imported days stand alone; commits attach to tickets that have an entry that week. */
export function buildDays(recs: readonly Rec[], imports: readonly ImportSlot[], commits: readonly Commit[], weekDays: readonly string[], idle: number): DayTable {
  const scanByDay = new Map<string, Rec[]>();
  for (const r of recs) {
    const day = dayOfMinute(r.minute);
    if (!weekDays.includes(day)) continue;
    const list = scanByDay.get(day);
    if (list) list.push(r);
    else scanByDay.set(day, [r]);
  }
  const importByDay = new Map<string, Map<string, number>>();
  for (const i of imports) {
    const day = dayOfMinute(i.minute);
    if (!weekDays.includes(day)) continue;
    const m = importByDay.get(day) ?? new Map<string, number>();
    const t = i.ticket || NO_TICKET;
    m.set(t, (m.get(t) ?? 0) + i.minutes / 60);
    importByDay.set(day, m);
  }
  const days: DayTable = {};
  const known = new Set<string>();
  for (const day of weekDays) {
    const cells: Record<string, DayCell> = {};
    const hours = importByDay.get(day) ?? dayHours(scanByDay.get(day) ?? [], idle);
    for (const [ticket, h] of hours) {
      cells[ticket] = { hours: round2(h), commits: 0 };
      known.add(ticket);
    }
    days[day] = cells;
  }
  for (const c of commits) {
    const cells = days[c.day];
    const ticket = c.ticket ?? NO_TICKET;
    if (!cells || !known.has(ticket)) continue;
    const cell = cells[ticket] ?? (cells[ticket] = { hours: 0, commits: 0 });
    cell.commits += 1;
  }
  return days;
}

export interface TimesheetRow {
  ticket: string;
  cells: { day: string; hours: number; commits: number }[];
  total: number;
  commits: number;
}

export interface TimesheetTable {
  rows: TimesheetRow[];
  dayTotals: number[];
  total: number;
}

export function toTable(days: DayTable, weekDays: readonly string[]): TimesheetTable {
  const tickets = new Set<string>();
  for (const d of weekDays) for (const t of Object.keys(days[d] ?? {})) tickets.add(t);
  const rows: TimesheetRow[] = [...tickets].map((ticket) => {
    const cells = weekDays.map((day) => ({ day, hours: days[day]?.[ticket]?.hours ?? 0, commits: days[day]?.[ticket]?.commits ?? 0 }));
    return { ticket, cells, total: round2(cells.reduce((a, c) => a + c.hours, 0)), commits: cells.reduce((a, c) => a + c.commits, 0) };
  });
  rows.sort((a, b) => {
    if ((a.ticket === NO_TICKET) !== (b.ticket === NO_TICKET)) return a.ticket === NO_TICKET ? 1 : -1;
    return b.total - a.total || a.ticket.localeCompare(b.ticket);
  });
  const dayTotals = weekDays.map((_, i) => round2(rows.reduce((a, r) => a + (r.cells[i]?.hours ?? 0), 0)));
  return { rows, dayTotals, total: round2(dayTotals.reduce((a, b) => a + b, 0)) };
}
