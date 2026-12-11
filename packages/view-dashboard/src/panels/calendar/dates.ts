/** Calendar-day math for the calendar panels (web copy of the server's pure helpers). A day is a `YYYY-MM-DD` key; arithmetic goes through UTC so DST never shifts it. */

export type WeekStart = "mon" | "sun";

const DAY_MS = 86_400_000;
const KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (n: number, w = 2): string => String(n).padStart(w, "0");

export const dayKey = (d: Date): string => `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function keyMs(key: string): number {
  const m = KEY_RE.exec(key);
  if (!m) return NaN;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? ms : NaN;
}

export const isKey = (key: string): boolean => !Number.isNaN(keyMs(key));

const msKey = (ms: number): string => {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

export const addDays = (key: string, n: number): string => msKey(keyMs(key) + n * DAY_MS);
export const daysBetween = (a: string, b: string): number => Math.round((keyMs(b) - keyMs(a)) / DAY_MS);
export const weekdayOf = (key: string): number => new Date(keyMs(key)).getUTCDay();

/** The first day of the month `offset` months from the one holding `key`. */
export function addMonths(key: string, offset: number): string {
  const d = new Date(keyMs(key));
  return msKey(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1));
}

export const weekStartOf = (key: string, weekStart: WeekStart): string => addDays(key, -((weekdayOf(key) - (weekStart === "mon" ? 1 : 0) + 7) % 7));

/** `count` weeks of seven keys, the first one holding `key`. */
export function weekRows(key: string, weekStart: WeekStart, count: number): string[][] {
  const start = weekStartOf(key, weekStart);
  return Array.from({ length: count }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(start, w * 7 + d)));
}

/** Six weeks of seven keys covering the month holding `key`. */
export const monthMatrix = (key: string, weekStart: WeekStart): string[][] => weekRows(`${key.slice(0, 8)}01`, weekStart, 6);

export function isoWeek(key: string): number {
  const ms = keyMs(key);
  const weekday = (new Date(ms).getUTCDay() + 6) % 7;
  const thursday = ms + (3 - weekday) * DAY_MS;
  const yearStart = Date.UTC(new Date(thursday).getUTCFullYear(), 0, 1);
  return Math.floor((thursday - yearStart) / (7 * DAY_MS)) + 1;
}

export interface SprintConfig {
  sprintStart: string;
  sprintLengthDays: number;
  cutoffDays: number;
}

export interface SprintInfo {
  number: number;
  start: string;
  end: string;
  day: number;
  length: number;
  cutoff: string | null;
  daysLeft: number;
}

function workingDays(start: string, length: number): string[] {
  const days: string[] = [];
  for (let i = 0; i < length; i++) {
    const key = addDays(start, i);
    const wd = weekdayOf(key);
    if (wd !== 0 && wd !== 6) days.push(key);
  }
  return days;
}

/** The sprint holding `today`, or null without a valid start or before the first sprint. */
export function sprintInfo(config: SprintConfig, today: string): SprintInfo | null {
  const length = Math.floor(config.sprintLengthDays);
  if (!isKey(config.sprintStart) || !(length >= 1)) return null;
  const offset = daysBetween(config.sprintStart, today);
  if (offset < 0) return null;
  const index = Math.floor(offset / length);
  const start = addDays(config.sprintStart, index * length);
  const end = addDays(start, length - 1);
  const back = Math.floor(config.cutoffDays);
  const working = workingDays(start, length);
  const cutoff = back > 0 ? (working[working.length - back] ?? null) : null;
  const lastWorking = working[working.length - 1];
  return { number: index + 1, start, end, day: offset - index * length + 1, length, cutoff, daysLeft: Math.max(0, daysBetween(today, lastWorking ?? end)) };
}

export const inSprint = (info: SprintInfo | null, key: string): boolean => info !== null && key >= info.start && key <= info.end;

export const sprintWorkingDays = (info: SprintInfo): string[] => workingDays(info.start, info.length);

/** Working days split into runs of consecutive days (one run per week). */
export function splitWeeks(days: readonly string[]): string[][] {
  const weeks: string[][] = [];
  for (const key of days) {
    const last = weeks[weeks.length - 1];
    if (last && daysBetween(last[last.length - 1] as string, key) === 1) last.push(key);
    else weeks.push([key]);
  }
  return weeks;
}

export const sprintName = (pattern: string, n: number): string => (pattern.trim() ? pattern.replace(/\{n\}/g, String(n)) : String(n));

export interface DatedLabel {
  date: string;
  label: string;
}

/** Lines `YYYY-MM-DD | label`; invalid dates skipped; sorted by date. */
export function parseDated(text: string): DatedLabel[] {
  const out: DatedLabel[] = [];
  for (const line of text.split(/\r?\n/)) {
    const bar = line.indexOf("|");
    const date = (bar < 0 ? line : line.slice(0, bar)).trim();
    if (!isKey(date)) continue;
    out.push({ date, label: bar < 0 ? "" : line.slice(bar + 1).trim() });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export interface CalEvent {
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  url?: string;
}

const isEvent = (v: unknown): v is CalEvent =>
  typeof v === "object" && v !== null && typeof (v as CalEvent).summary === "string" && typeof (v as CalEvent).start === "string";

/** The events of a `calendar` / `agenda` collector value (`{events, from, days}`). */
export function eventsOf(data: unknown): { events: CalEvent[]; from: string; days: number } {
  const o = (typeof data === "object" && data !== null ? data : {}) as { events?: unknown; from?: unknown; days?: unknown };
  return {
    events: Array.isArray(o.events) ? o.events.filter(isEvent) : [],
    from: typeof o.from === "string" ? o.from : "",
    days: typeof o.days === "number" ? o.days : 0,
  };
}

const timeOf = (iso: string): string => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export interface DayEvent {
  key: string;
  time: string;
  event: CalEvent;
}

/** One entry per local day an event covers (all-day: start .. end exclusive; timed: the day of its start), sorted by day then time. */
export function dayEvents(events: readonly CalEvent[]): DayEvent[] {
  const out: DayEvent[] = [];
  for (const e of events) {
    if (e.allDay) {
      const last = isKey(e.end) && e.end > e.start ? addDays(e.end, -1) : e.start;
      for (let k = e.start, n = 0; k <= last && n < 62; k = addDays(k, 1), n++) out.push({ key: k, time: "", event: e });
    } else {
      const d = new Date(e.start);
      if (!Number.isNaN(d.getTime())) out.push({ key: dayKey(d), time: timeOf(e.start), event: e });
    }
  }
  return out.sort((a, b) => (a.key !== b.key ? (a.key < b.key ? -1 : 1) : a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
}
