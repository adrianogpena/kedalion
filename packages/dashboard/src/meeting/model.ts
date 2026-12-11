export interface Person {
  name: string;
  /** Local `YYYY-MM-DD` when marked spoken, "" otherwise. */
  day: string;
}

export interface MeetingData {
  people: { name: string; spoken: boolean }[];
}

export const MAX_NAME = 60;
export const MAX_NAMES = 50;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function localDay(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Trims, drops empty, over-limit and duplicate names (case-insensitive), caps the count. */
export function parsePeople(raw: readonly { name: unknown; day: unknown }[]): Person[] {
  const out: Person[] = [];
  for (const r of raw) {
    if (typeof r.name !== "string") continue;
    const name = r.name.trim();
    if (!name || name.length > MAX_NAME || out.some((p) => same(p.name, name)) || out.length >= MAX_NAMES) continue;
    out.push({ name, day: typeof r.day === "string" && DAY_RE.test(r.day) ? r.day : "" });
  }
  return out;
}

/** Spoken marks of an earlier day are dropped. */
export const fresh = (people: Person[], today: string): Person[] => people.map((p) => (p.day === today ? p : p.day ? { ...p, day: "" } : p));

export const sortedNames = <T extends { name: string }>(list: readonly T[]): T[] =>
  [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

export function toView(people: Person[], today: string): MeetingData {
  return { people: sortedNames(people).map((p) => ({ name: p.name, spoken: p.day === today })) };
}

export function toggle(people: Person[], name: string, today: string): Person[] {
  if (!people.some((p) => p.name === name)) return people;
  return people.map((p) => (p.name === name ? { ...p, day: p.day === today ? "" : today } : p));
}

export function add(people: Person[], name: string): Person[] {
  const n = name.trim();
  if (!n || n.length > MAX_NAME || people.length >= MAX_NAMES || people.some((p) => same(p.name, n))) return people;
  return [...people, { name: n, day: "" }];
}

export function rename(people: Person[], from: string, to: string): Person[] {
  const n = to.trim();
  if (!people.some((p) => p.name === from) || !n || n.length > MAX_NAME || n === from) return people;
  if (people.some((p) => p.name !== from && same(p.name, n))) return people;
  return people.map((p) => (p.name === from ? { ...p, name: n } : p));
}

export const remove = (people: Person[], name: string): Person[] => people.filter((p) => p.name !== name);

export const reset = (people: Person[]): Person[] => people.map((p) => (p.day ? { ...p, day: "" } : p));
