/** A file path on a terminal line: its text without the `:line:col`, and the columns it spans (`end` exclusive). */
export type PathLink = { text: string; start: number; end: number; line?: number; column?: number };

const SUFFIX = String.raw`(?::(\d+)(?::(\d+))?|\((\d+),(\d+)\))?`;
const PATTERNS = [
  // `C:\x\y`, `\\host\share`
  new RegExp(String.raw`()((?:\b[A-Za-z]:[\\/]|\\\\)[^\s"'<>|*?:()]+)` + SUFFIX, "g"),
  // `src/x.ts`, `./x`, `~/x`, `/usr/x`, `src\x.ts`
  new RegExp(String.raw`(^|[\s('"\x60=:\[])((?:~|\.{1,2})?[\\/]?[\w.@+-]+(?:[\\/][\w.@+-]+)+)` + SUFFIX, "g"),
  // `x.ts:12`: a bare name needs a line number
  new RegExp(String.raw`(^|[\s('"\x60=\[])([\w@+-][\w.@+-]*\.[A-Za-z]\w*)(?=:\d|\(\d+,\d)` + SUFFIX, "g"),
];
const URL_RE = /\b[a-z][\w+.-]*:\/\/[^\s"'<>`]+/gi;

const num = (s: string | undefined): number | undefined => (s === undefined ? undefined : Number(s));

/** Paths on a line, left to right, never overlapping each other or a URL. Whether they exist is the caller's question. */
export function findPathLinks(line: string): PathLink[] {
  const taken: [number, number][] = [...line.matchAll(URL_RE)].map((m) => [m.index, m.index + m[0].length]);
  const out: PathLink[] = [];
  for (const re of PATTERNS) {
    for (const m of line.matchAll(re)) {
      const [all, lead = "", raw = "", l1, c1, l2, c2] = m;
      const start = m.index + lead.length;
      const row = num(l1 ?? l2);
      // A sentence's closing dot is not part of a path.
      const text = row === undefined ? raw.replace(/\.+$/, "") : raw;
      const end = row === undefined ? start + text.length : m.index + all.length;
      if (!text || taken.some(([a, b]) => start < b && end > a)) continue;
      taken.push([start, end]);
      out.push({ text, start, end, ...(row === undefined ? {} : { line: row }), ...(row === undefined ? {} : { column: num(c1 ?? c2) }) });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
