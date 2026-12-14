/** The terms of a search query, to mark them in hits. Mirrors the grammar of the server (explorer.md, Search). */

const TYPES = new Set(["file", "dir", "folder", "image", "pic", "picture", "video", "audio", "archive", "doc", "document"]);
const FILTER = /^(type|case|larger|largerthan|smaller|smallerthan|newer|newerthan|older|olderthan)[:=](.+)$/i;
const SIZE = /^\d+(\.\d+)?(b|k|kb|m|mb|g|gb)?$/i;
const TIME = /^(\d{4}-\d{2}-\d{2}|\d+(\.\d+)?[hdw]?)$/i;

export interface Terms {
  /** Alternatives (`|`), each a list of terms. */
  any: string[][];
  /** `case:exact`: terms compare as typed. */
  exact: boolean;
}

export function parseTerms(q: string): Terms {
  const out: Terms = { any: [], exact: false };
  let current: string[] = [];
  const close = () => {
    if (current.length) out.any.push(current);
    current = [];
  };
  for (const m of q.matchAll(/"([^"]*)"?|(\S+)/g)) {
    if (m[1] !== undefined) {
      if (m[1]) current.push(m[1]);
      continue;
    }
    const token = m[2]!;
    const filter = FILTER.exec(token);
    if (filter) {
      const key = filter[1]!.toLowerCase().replace(/than$/, "");
      const value = filter[2]!.toLowerCase();
      if (key === "case" && value === "exact") {
        out.exact = true;
        continue;
      }
      if (key === "type" && value.split(/[|,]/).every((t) => TYPES.has(t))) continue;
      if ((key === "larger" || key === "smaller") && SIZE.test(value)) continue;
      if ((key === "newer" || key === "older") && TIME.test(value)) continue;
    }
    token.split("|").forEach((part, i) => {
      if (i > 0) close();
      if (part) current.push(part);
    });
  }
  close();
  return out;
}

/**
 * Where to mark `text`: the first term of the first alternative that matches whole, else the first term found
 * (a content line is cut, so it may not hold every term). Null when none is in it.
 */
export function markRange({ any, exact }: Terms, text: string): [number, number] | null {
  const fold = (s: string) => (exact ? s : s.toLowerCase());
  const hay = fold(text);
  const at = (term: string): [number, number] | null => {
    const i = hay.indexOf(fold(term));
    return i < 0 ? null : [i, i + term.length];
  };
  const whole = any.find((alt) => alt.every((term) => at(term)));
  if (whole) return at(whole[0]!);
  for (const term of any.flat()) {
    const found = at(term);
    if (found) return found;
  }
  return null;
}
