import { diff } from '@codemirror/merge';

/** The positions of one change block that navigation and counting read (a `Chunk` of `@codemirror/merge`). */
export interface LineChunk {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
}

interface LineDoc {
  length: number;
  lineAt(pos: number): { number: number };
}

/** The change block holding the position (in the modified document), or -1. */
export function chunkAt(chunks: readonly LineChunk[], head: number, length: number): number {
  return chunks.findIndex((c) => head >= Math.min(c.fromB, length) && head <= Math.min(Math.max(c.fromB, c.toB - 1), length));
}

/** The next (`dir` 1) or previous (-1) change block from the position, wrapping around; -1 without changes. */
export function stepChunk(chunks: readonly LineChunk[], head: number, length: number, dir: 1 | -1): number {
  if (!chunks.length) return -1;
  if (dir === 1) return Math.max(0, chunks.findIndex((c) => Math.min(c.fromB, length) > head));
  for (let i = chunks.length - 1; i >= 0; i--) {
    const c = chunks[i]!;
    if (Math.min(Math.max(c.fromB, c.toB - 1), length) < head) return i;
  }
  return chunks.length - 1;
}

/** Added and removed line counts over all change blocks. */
export function lineStats(a: LineDoc, b: LineDoc, chunks: readonly LineChunk[]): { added: number; removed: number } {
  const lines = (doc: LineDoc, from: number, to: number) =>
    from === to ? 0 : doc.lineAt(Math.min(to - 1, doc.length)).number - doc.lineAt(from).number + 1;
  let added = 0;
  let removed = 0;
  for (const c of chunks) {
    removed += lines(a, c.fromA, c.toA);
    added += lines(b, c.fromB, c.toB);
  }
  return { added, removed };
}

/** One character per distinct line is diffed; surrogates are skipped, so this many fit. */
const MAX_KEYS = 0xffff - 0x800;

/**
 * `original` with each line that differs from its `modified` counterpart only in whitespace replaced by that line, so a
 * plain diff of the two no longer shows it (like `git diff -w`, which prints such lines as the new file has them).
 */
export function alignWhitespace(original: string, modified: string): string {
  const a = original.split(/\r?\n/);
  const b = modified.split(/\r?\n/);
  const keys = new Map<string, string>();
  const encode = (lines: string[]) =>
    lines
      .map((line) => {
        const key = line.replace(/\s+/g, '');
        let char = keys.get(key);
        if (char === undefined) {
          const n = keys.size + 1;
          keys.set(key, (char = String.fromCharCode(n < 0xd800 ? n : n + 0x800)));
        }
        return char;
      })
      .join('');
  const encodedA = encode(a);
  const encodedB = encode(b);
  if (keys.size >= MAX_KEYS) return original;
  let posA = 0;
  let posB = 0;
  const copy = (end: number) => {
    while (posA < end) a[posA++] = b[posB++]!;
  };
  for (const change of diff(encodedA, encodedB)) {
    copy(change.fromA);
    posA = change.toA;
    posB = change.toB;
  }
  copy(a.length);
  return a.join('\n');
}
