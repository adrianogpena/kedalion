import { statSync } from "node:fs";
import { type ParserOpts, readTraceFile } from "./parser";
import type { Step } from "./types";

export const TRACE_CACHE_BYTES = 64 * 1024 * 1024;

export interface Cache {
  get(path: string, opts?: ParserOpts): { steps: Step[]; cwd?: string };
}

/** In-memory LRU of parsed transcripts, keyed by path and checked against size and mtime, capped by source bytes. */
export function createCache(maxBytes = TRACE_CACHE_BYTES): Cache {
  const entries = new Map<string, { stamp: string; bytes: number; value: { steps: Step[]; cwd?: string } }>();
  let total = 0;
  const drop = (key: string) => {
    const old = entries.get(key);
    if (old) total -= old.bytes;
    entries.delete(key);
  };
  return {
    get(path, opts) {
      let stamp: string;
      let bytes: number;
      try {
        const st = statSync(path);
        stamp = `${st.size}:${st.mtimeMs}`;
        bytes = st.size;
      } catch {
        drop(path);
        return { steps: [] };
      }
      const hit = entries.get(path);
      if (hit && hit.stamp === stamp) {
        entries.delete(path);
        entries.set(path, hit);
        return hit.value;
      }
      drop(path);
      const value = readTraceFile(path, opts);
      entries.set(path, { stamp, bytes, value });
      total += bytes;
      while (total > maxBytes && entries.size > 1) {
        const oldest = entries.keys().next().value as string;
        drop(oldest);
      }
      return value;
    },
  };
}
