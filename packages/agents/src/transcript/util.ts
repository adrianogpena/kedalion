import { closeSync, openSync, readSync } from "node:fs";

export type Entry = Record<string, any>;

export const HEAD_BYTES = 64 * 1024;
export const TAIL_WINDOW = 512 * 1024;

export function readRange(file: string, start: number, length: number): string {
  if (length <= 0) return "";
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const n = readSync(fd, buf, got, length - got, start + got);
      if (n <= 0) break;
      got += n;
    }
    return buf.subarray(0, got).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

export function parseLines(text: string, dropFirst: boolean, dropLast: boolean): Entry[] {
  const lines = text.split("\n");
  if (dropFirst) lines.shift();
  if (dropLast) lines.pop();
  const out: Entry[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object" && !Array.isArray(v)) out.push(v);
    } catch {
      // partial or corrupt line
    }
  }
  return out;
}

/** Entries of the last 512 KB of a file (the partial first line dropped when the window misses the start). */
export function tailEntries(file: string, size: number): Entry[] {
  const start = Math.max(0, size - TAIL_WINDOW);
  return parseLines(readRange(file, start, size - start), start > 0, false);
}
