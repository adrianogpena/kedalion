import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { readFileSync, renameSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { renameWithRetry, type RenameRetryOptions } from "./rename-retry";

/** Tail of each file's write queue, keyed by absolute path: writes to one file never overlap (FIFO). */
const queues = new Map<string, Promise<unknown>>();

function enqueue<T>(file: string, job: () => Promise<T>): Promise<T> {
  const key = resolve(file);
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(job);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

export interface WriteJsonOptions {
  /** File mode (0o600 for secrets). */
  mode?: number;
  /** Test hook for the rename step. */
  renameOptions?: RenameRetryOptions;
}

const TMP_RE = (file: string, pid: number) => new RegExp(`^${escapeRe(basename(file))}\\.${pid}\\.[0-9a-f]{8}\\.kd-tmp$`);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Removes this process's stale `<file>.<pid>.<8 hex>.kd-tmp` files beside `file`. */
async function sweep(file: string): Promise<void> {
  const re = TMP_RE(file, process.pid);
  const dir = dirname(file);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const n of names) if (re.test(n)) await rm(resolve(dir, n), { force: true }).catch(() => {});
}

/** Writes `JSON.stringify(value, null, 2) + "\n"` atomically (temp beside the file, rename over it). */
export function writeJson(file: string, value: unknown, opts: WriteJsonOptions = {}): Promise<void> {
  return enqueue(file, async () => {
    await mkdir(dirname(file), { recursive: true });
    await sweep(file);
    const tmp = `${file}.${process.pid}.${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}.kd-tmp`;
    try {
      const text = `${JSON.stringify(value, null, 2)}\n`;
      await writeFile(tmp, text, opts.mode === undefined ? undefined : { mode: opts.mode });
      await renameWithRetry(tmp, file, opts.renameOptions);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  });
}

function aside(file: string, log: (m: string) => void): string {
  const to = `${file}.corrupt-${Date.now()}`;
  log(`Unreadable JSON file moved aside: ${file} -> ${to}`);
  return to;
}

function accepted<T>(value: unknown, accept?: (v: unknown) => v is T): value is T {
  return !accept || accept(value);
}

/**
 * Missing file = undefined; other read errors throw. Unparsable JSON, or a value `accept` rejects, is renamed
 * `<file>.corrupt-<epoch ms>`, logged, and reads as undefined.
 */
export async function readJson<T = unknown>(
  file: string,
  accept?: (value: unknown) => value is T,
  log: (message: string) => void = (m) => console.error(m),
): Promise<T | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (accepted(value, accept)) return value;
  } catch {
    // quarantined below
  }
  await rename(file, aside(file, log)).catch(() => {});
  return undefined;
}

/** Synchronous variant of `readJson` (boot-time reads). */
export function readJsonSync<T = unknown>(
  file: string,
  accept?: (value: unknown) => value is T,
  log: (message: string) => void = (m) => console.error(m),
): T | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (accepted(value, accept)) return value;
  } catch {
    // quarantined below
  }
  try {
    renameSync(file, aside(file, log));
  } catch {
    // best effort
  }
  return undefined;
}
