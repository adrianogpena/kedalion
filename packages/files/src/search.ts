import type { Dirent } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { globMatch } from "@kedalion/platform/glob";
import { ignoreCase } from "./confine";
import { isBinary } from "./encoding";
import { collator } from "./read";
import { matchAt, needsStat, parseSearchQuery, statMatches, typeMatches, type SearchQuery } from "./search-query";

export const MAX_SEARCH_HITS = 5000;
export const MAX_NAME_HITS = 200_000;
const MAX_CONTENT_BYTES = 1_000_000;
const MAX_HITS_PER_FILE = 20;
const SKIP_DIRS = new Set(["node_modules", ".git"]);

export interface SearchHit {
  /** Relative to the root, `/`-separated. */
  path: string;
  kind: "file" | "dir";
  /** 1-based; set on content hits. */
  line?: number;
  text?: string;
}

/**
 * Walks the tree below `start` breadth-first and yields name hits and, with `content`, lines matching the terms in
 * text files up to 1 MB. Skips links, `node_modules`, `.git` and `exclude` matches; returns as soon as `signal` aborts.
 * The caller applies the hit cap (`MAX_SEARCH_HITS`, `MAX_NAME_HITS`).
 */
export async function* searchTree(
  start: { abs: string; rel: string },
  query: { q: string; content: boolean; exclude?: string[]; now?: number },
  signal: AbortSignal,
): AsyncGenerator<SearchHit> {
  const q = parseSearchQuery(query.q, query.now);
  const withStat = needsStat(q);
  const queue = [start];
  while (queue.length && !signal.aborted) {
    const dir = queue.shift()!;
    let dirents: Dirent[];
    try {
      dirents = await readdir(dir.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => collator.compare(a.name, b.name));
    for (const d of dirents) {
      if (signal.aborted) return;
      if (d.isSymbolicLink() || SKIP_DIRS.has(d.name) || !(d.isDirectory() || d.isFile())) continue;
      const rel = dir.rel ? `${dir.rel}/${d.name}` : d.name;
      if (query.exclude?.some((g) => globMatch(g, rel, { ignoreCase }))) continue;
      const abs = join(dir.abs, d.name);
      const kind = d.isDirectory() ? "dir" : "file";
      if (d.isDirectory()) queue.push({ abs, rel });
      const nameHit = matchAt(q, d.name) >= 0;
      const wantContent = kind === "file" && query.content && q.any.length > 0;
      if (!(nameHit || wantContent) || !typeMatches(q, d.name, kind)) continue;
      if (withStat) {
        const st = await stat(abs).catch(() => null);
        if (!st || !statMatches(q, st, kind)) continue;
      }
      if (nameHit) yield { path: rel, kind };
      if (wantContent) {
        for (const hit of await contentHits(abs, q)) {
          if (signal.aborted) return;
          yield { path: rel, kind: "file", ...hit };
        }
      }
    }
  }
}

/** Up to 20 lines of a text file matching the terms of `q`; [] for big, binary or unreadable files. */
async function contentHits(file: string, q: SearchQuery): Promise<Array<{ line: number; text: string }>> {
  try {
    if ((await stat(file)).size > MAX_CONTENT_BYTES) return [];
    const bytes = await readFile(file);
    if (isBinary(bytes.subarray(0, 8192))) return [];
    const hits: Array<{ line: number; text: string }> = [];
    const lines = new TextDecoder().decode(bytes).split(/\r?\n/);
    for (let i = 0; i < lines.length && hits.length < MAX_HITS_PER_FILE; i++) {
      const at = matchAt(q, lines[i]!);
      if (at < 0) continue;
      const from = Math.max(0, at - 100);
      hits.push({ line: i + 1, text: lines[i]!.slice(from, from + 300).trim() });
    }
    return hits;
  } catch {
    return [];
  }
}
