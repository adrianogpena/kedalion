import { RE2JS } from "re2js";

export type FindOptions = { caseSensitive?: boolean; regex?: boolean };
export type FindMatch = { row: number; col: number; len: number };

export const MAX_MATCHES = 10000;

/** Matches per line; regex through re2js (linear time), so a hostile pattern cannot stall. A bad pattern gives no matches. */
export function searchLines(lines: readonly string[], query: string, o: FindOptions = {}): FindMatch[] {
  if (!query) return [];
  const out: FindMatch[] = [];
  if (o.regex) {
    let pattern: RE2JS;
    try {
      pattern = RE2JS.compile(query, o.caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE);
    } catch {
      return [];
    }
    for (let row = 0; row < lines.length && out.length < MAX_MATCHES; row++) {
      const text = lines[row]!;
      const m = pattern.matcher(text);
      while (out.length < MAX_MATCHES && m.find()) {
        const start = m.start();
        const end = m.end();
        if (end > start) out.push({ row, col: start, len: end - start });
      }
    }
    return out;
  }
  const needle = o.caseSensitive ? query : query.toLowerCase();
  for (let row = 0; row < lines.length && out.length < MAX_MATCHES; row++) {
    const text = o.caseSensitive ? lines[row]! : lines[row]!.toLowerCase();
    let at = text.indexOf(needle);
    while (at !== -1 && out.length < MAX_MATCHES) {
      out.push({ row, col: at, len: needle.length });
      at = text.indexOf(needle, at + needle.length);
    }
  }
  return out;
}

/** Next index from `current` (-1 = none yet), wrapping; -1 when there are no matches. */
export function stepIndex(current: number, count: number, dir: 1 | -1): number {
  if (count === 0) return -1;
  if (current < 0) return dir === 1 ? 0 : count - 1;
  return (current + dir + count) % count;
}
