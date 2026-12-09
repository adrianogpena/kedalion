import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

export const dir = import.meta.dir;
export const eventsFile = join(dir, 'events.jsonl');

let run = 'unset';
export const setRun = (r: string) => {
  run = r;
};

/** One JSON line, appended synchronously (the write is done when this returns; a logoff kills the process). */
export function log(thread: 'main' | 'worker' | 'console', event: string, data: Record<string, unknown> = {}) {
  const line = JSON.stringify({ t: new Date().toISOString(), ms: Date.now(), run, pid: process.pid, thread, event, ...data });
  appendFileSync(eventsFile, `${line}\n`);
}
