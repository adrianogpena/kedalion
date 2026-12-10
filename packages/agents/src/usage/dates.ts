const pad = (n: number): string => String(n).padStart(2, "0");

/** Local date `YYYY-MM-DD` of an epoch ms. */
export function dayOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local midnight (epoch ms) of a `YYYY-MM-DD` day; undefined for anything else. */
export function dayStart(day: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return undefined;
  return date.getTime();
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return dayOf(new Date(y, m - 1, d + n).getTime());
}

/** Whole days from `a` to `b` (b - a). */
export function diffDays(a: string, b: string): number {
  return Math.round(((dayStart(b) ?? 0) - (dayStart(a) ?? 0)) / 86_400_000);
}

/** ISO weekday of a day, 1 = Monday .. 7 = Sunday. */
export function isoWeekday(day: string): number {
  const w = new Date(dayStart(day) ?? 0).getDay();
  return w === 0 ? 7 : w;
}
