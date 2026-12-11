export type PaletteItem = {
  id: string;
  group: string;
  label: string;
  keywords: string[];
  hint?: string;
  run(): unknown;
};

export const PALETTE_LIMIT = 60;

/** The query as scored: trimmed, lower-cased, one leading `:` or `>` removed. */
export function cleanQuery(raw: string): string {
  let q = raw.trim().toLowerCase();
  if (q.startsWith(":") || q.startsWith(">")) q = q.slice(1).trim();
  return q;
}

/** Score of one item for a cleaned query; 0 hides it. */
export function scoreItem(item: Pick<PaletteItem, "label" | "keywords">, q: string): number {
  if (!q) return 1;
  const label = item.label.toLowerCase();
  const keywords = item.keywords.map((k) => k.toLowerCase());
  const words = q.split(/\s+/);
  if (words.length > 1 && keywords[0] === words[0]) {
    if (words.slice(1).every((w) => label.includes(w))) return 100;
  }
  let best = 0;
  for (const k of keywords) {
    if (k === q) best = Math.max(best, 90);
    else if (k.startsWith(q)) best = Math.max(best, 60);
    else if (k.includes(q)) best = Math.max(best, 30);
  }
  if (label.startsWith(q)) best = Math.max(best, 50);
  else if (label.includes(q)) best = Math.max(best, 20);
  return best;
}

/** Items matching the raw query, best first (empty query: given order), at most 60. */
export function filterItems(items: PaletteItem[], raw: string, limit = PALETTE_LIMIT): PaletteItem[] {
  const q = cleanQuery(raw);
  if (!q) return items.slice(0, limit);
  return items
    .map((item, i) => ({ item, i, s: scoreItem(item, q) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((r) => r.item);
}
