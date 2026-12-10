import { closeSync, fstatSync, openSync, readSync } from "node:fs";

export const TAIL_BACKFILL_BYTES = 512 * 1024;
export const TAIL_RING = 600;
const POLL_MS = 1000;

export interface TailParser {
  push(line: string): void;
  steps(): unknown[];
}

export interface Tailer {
  stop(): void;
}

/**
 * Backfills the last 512 KB of a jsonl (partial first line dropped), then polls appended bytes (1 s). `onSteps` gets the newest 600 steps
 * after the backfill and whenever lines were added; a shrinking file starts over with a new parser.
 */
export function createTailer(path: string, opts: { parser: () => TailParser; onSteps(steps: unknown[]): void; pollMs?: number }): Tailer {
  let parser: TailParser | undefined;
  let offset = 0;
  let carry: Buffer = Buffer.alloc(0);
  let started = false;
  let stopped = false;

  const poll = () => {
    if (stopped) return;
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch {
      return;
    }
    try {
      const size = fstatSync(fd).size;
      let from = offset;
      let dropFirst = false;
      let reset = false;
      if (!started) {
        from = Math.max(0, size - TAIL_BACKFILL_BYTES);
        dropFirst = from > 0;
      } else if (size < offset) {
        from = 0;
        reset = true;
      } else if (size === offset) return;
      if (!parser || reset) {
        parser = opts.parser();
        carry = Buffer.alloc(0);
      }
      const active = parser;
      const buf = Buffer.alloc(size - from);
      let got = 0;
      while (got < buf.length) {
        const n = readSync(fd, buf, got, buf.length - got, from + got);
        if (n <= 0) break;
        got += n;
      }
      offset = from + got;
      let data = Buffer.concat([carry, buf.subarray(0, got)]);
      if (dropFirst) {
        const nl = data.indexOf(10);
        data = nl < 0 ? Buffer.alloc(0) : data.subarray(nl + 1);
      }
      const last = data.lastIndexOf(10);
      carry = last < 0 ? data : data.subarray(last + 1);
      let pushed = 0;
      if (last >= 0) {
        for (const line of data.subarray(0, last).toString("utf8").split("\n")) {
          if (!line.trim()) continue;
          active.push(line);
          pushed++;
        }
      }
      const first = !started;
      started = true;
      if (pushed > 0 || first || reset) opts.onSteps(active.steps().slice(-TAIL_RING));
    } finally {
      closeSync(fd);
    }
  };

  poll();
  const timer = setInterval(poll, opts.pollMs ?? POLL_MS);
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
