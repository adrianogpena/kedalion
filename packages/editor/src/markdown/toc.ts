/** A heading of the rendered document. */
export interface Heading {
  level: number;
  text: string;
  /** GitHub-style anchor. */
  slug: string;
}

/** The heading closest to a tick: spy offset from the container top, click scroll offset (px). */
export const SPY_OFFSET = 16;
export const CLICK_OFFSET = 8;
/** TOC rail tick widths by heading level (1, 2, 3 and deeper). */
export const TICK_WIDTHS = [20, 14, 8] as const;

export const tickWidth = (level: number): number => TICK_WIDTHS[Math.min(Math.max(level, 1), 3) - 1]!;

/** Index of the section being read: the last heading whose top (relative to the container's top) is at or above `offset`; the last heading when scrolled to the bottom, 0 before the first one. */
export function activeHeading(tops: readonly number[], offset: number, atBottom: boolean): number {
  if (tops.length === 0) return -1;
  if (atBottom) return tops.length - 1;
  let active = 0;
  for (let i = 0; i < tops.length; i++) {
    if (tops[i]! <= offset) active = i;
    else break;
  }
  return active;
}

/** GitHub-style anchor: lower case, letters, marks, digits, `_` and `-` of any script kept, spaces become `-`. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\- ]+/gu, "")
    .replace(/ /g, "-");
}

/** The anchors of headings in order; a repeated one gets `-1`, `-2`, ... like GitHub. */
export function headingSlugs(texts: readonly string[]): string[] {
  const seen = new Map<string, number>();
  const taken = new Set<string>();
  return texts.map((text) => {
    const base = slugify(text);
    let n = seen.get(base) ?? 0;
    let slug = n ? `${base}-${n}` : base;
    while (taken.has(slug)) slug = `${base}-${++n}`;
    seen.set(base, n + 1);
    taken.add(slug);
    return slug;
  });
}

const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();

/** The headings whose text contains `query` (accents and case ignored); all of them for an empty query. */
export function filterHeadings<T extends { text: string }>(headings: readonly T[], query: string): T[] {
  const q = plain(query.trim());
  return q ? headings.filter((h) => plain(h.text).includes(q)) : [...headings];
}

/** The heading an `#anchor` points at (the fragment may be percent-encoded); undefined when none matches. */
export function findAnchor<T extends { slug: string }>(headings: readonly T[], fragment: string): T | undefined {
  let wanted = fragment.replace(/^#/, "");
  try {
    wanted = decodeURIComponent(wanted);
  } catch {
    // keep the raw fragment
  }
  wanted = wanted.toLowerCase();
  return headings.find((h) => h.slug === wanted);
}
