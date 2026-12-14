/** Ranking of quick open: recent files first, then by how well the name matches. */

export interface Candidate {
  project: string;
  path: string;
}

export const candidateKey = (c: Candidate): string => `${c.project}:${c.path}`;

/** 0 hides the file. `q` is lower-case, `/`-separated and not empty. */
export function scorePath(path: string, q: string): number {
  const lower = path.toLowerCase();
  const name = lower.slice(lower.lastIndexOf("/") + 1);
  if (name === q) return 100;
  if (name.startsWith(q)) return 80;
  const at = name.indexOf(q);
  if (at > 0) return /[-_. ]/.test(name[at - 1]!) ? 60 : 50;
  if (lower.includes(q)) return 30;
  let k = 0;
  for (const c of name) if (c === q[k]) k++;
  return k === q.length ? 10 : 0;
}

/**
 * The best `limit` matches. `recent` holds `candidateKey`s, newest first; with an empty query the others keep
 * their order, else a shorter name wins a tie.
 */
export function rankFiles<T extends Candidate>(items: readonly T[], query: string, recent: readonly string[], limit: number): T[] {
  const q = query.trim().toLowerCase().replaceAll("\\", "/");
  const order = new Map(recent.map((key, i) => [key, i]));
  const rows: { item: T; recent: number; score: number; length: number }[] = [];
  for (const item of items) {
    const score = q ? scorePath(item.path, q) : 1;
    if (!score) continue;
    rows.push({
      item,
      recent: order.get(candidateKey(item)) ?? order.size,
      score,
      length: q ? item.path.length - item.path.lastIndexOf("/") : 0,
    });
  }
  rows.sort((a, b) => a.recent - b.recent || b.score - a.score || a.length - b.length);
  return rows.slice(0, limit).map((r) => r.item);
}
