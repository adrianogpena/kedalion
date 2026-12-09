import { rename as fsRename, stat } from "node:fs/promises";

const RETRY_CODES = new Set(["EACCES", "EPERM", "EBUSY"]);

export interface RenameRetryOptions {
  /** How long to keep retrying, in ms; default 10 s. */
  timeoutMs?: number;
  /** Injected in tests. */
  rename?: (from: string, to: string) => Promise<void>;
  platform?: NodeJS.Platform;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * `rename`, retried on Windows while EACCES / EPERM / EBUSY last, sleeping `min(100, attempt*10)` ms.
 * A target that exists and is not a regular file is not retried. Elsewhere one attempt.
 */
export async function renameWithRetry(from: string, to: string, opts: RenameRetryOptions = {}): Promise<void> {
  const rename = opts.rename ?? fsRename;
  if ((opts.platform ?? process.platform) !== "win32") return rename(from, to);
  const sleep = opts.sleep ?? ((ms: number) => Bun.sleep(ms));
  const deadline = Date.now() + (opts.timeoutMs ?? 10_000);
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (!code || !RETRY_CODES.has(code) || Date.now() >= deadline) throw err;
      if (await stat(to).then((s) => !s.isFile(), () => false)) throw err;
      await sleep(Math.min(100, attempt * 10));
    }
  }
}
