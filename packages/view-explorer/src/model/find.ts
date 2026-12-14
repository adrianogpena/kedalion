/** Find in the tree (explorer.md L162) over the name index of one project. */
import type { SearchHit } from "@kedalion/contract/explorer";

export const MAX_FORCED_OPEN = 400;

export interface FindResult {
  /** Matched entries by path: the indices of the entry's name to highlight. */
  matches: Map<string, number[]>;
  /** Folder path -> matched entries below it ('' is the project root). */
  counts: Map<string, number>;
  /** Matched paths in tree order. */
  order: string[];
  /** Folder paths the filter opens, outer before inner, capped at `MAX_FORCED_OPEN`. */
  open: Set<string>;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

interface Key {
  path: string;
  parts: string[];
  dir: boolean;
}

/** Segment by segment, folders before files. */
function treeOrder(a: Key, b: Key): number {
  for (let i = 0; ; i++) {
    const x = a.parts[i];
    const y = b.parts[i];
    if (x === undefined || y === undefined) return a.parts.length - b.parts.length;
    if (x === y) continue;
    const xDir = a.dir || i < a.parts.length - 1;
    const yDir = b.dir || i < b.parts.length - 1;
    if (xDir !== yDir) return xDir ? -1 : 1;
    return collator.compare(x, y) || (x < y ? -1 : 1);
  }
}

/** Entries whose name contains `query` (their path when it has a `/`); undefined for an empty query. */
export function findInTree(query: string, names: readonly SearchHit[]): FindResult | undefined {
  const q = query.trim().replace(/\\/g, "/").toLowerCase();
  if (!q) return undefined;
  const byPath = q.includes("/");
  const matches = new Map<string, number[]>();
  const counts = new Map<string, number>();
  const found: Key[] = [];
  for (const e of names) {
    const name = e.path.slice(e.path.lastIndexOf("/") + 1);
    const at = (byPath ? e.path : name).toLowerCase().indexOf(q);
    if (at < 0) continue;
    const start = byPath ? at - (e.path.length - name.length) : at;
    const positions: number[] = [];
    for (let i = 0; i < q.length; i++) if (start + i >= 0) positions.push(start + i);
    matches.set(e.path, positions);
    found.push({ path: e.path, parts: e.path.split("/"), dir: e.kind === "dir" });
    for (let dir = parentOf(e.path); ; dir = parentOf(dir)) {
      counts.set(dir, (counts.get(dir) ?? 0) + 1);
      if (!dir) break;
    }
  }
  found.sort(treeOrder);

  const open = new Set<string>(found.length ? [""] : []);
  for (const { parts } of found) {
    for (let i = 1; i < parts.length && open.size < MAX_FORCED_OPEN; i++) open.add(parts.slice(0, i).join("/"));
    if (open.size >= MAX_FORCED_OPEN) break;
  }
  return { matches, counts, order: found.map((f) => f.path), open };
}
