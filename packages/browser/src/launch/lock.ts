import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppError } from "@kedalion/contract";

export interface LockDeps {
  pid: number;
  now(): number;
  processAlive(pid: number): boolean;
  processStartTime(pid: number): Promise<number | null> | number | null;
}

export const LOCK_IN_USE = "The browser profile is in use by another Kedalion; close it and retry.";

const lockFile = (profile: string) => join(profile, "kedalion.lock");

function readLock(file: string): { pid: number; startedAt: unknown } | undefined {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown; startedAt?: unknown };
    return typeof v.pid === "number" ? { pid: v.pid, startedAt: v.startedAt } : undefined;
  } catch {
    return undefined;
  }
}

/** `<profile>/kedalion.lock` {pid, startedAt}; throws browser_unavailable when another live Kedalion owns it. */
export async function acquireLock(profile: string, deps: LockDeps): Promise<void> {
  mkdirSync(profile, { recursive: true });
  const file = lockFile(profile);
  const startedAt = (await deps.processStartTime(deps.pid)) ?? deps.now();
  const body = JSON.stringify({ pid: deps.pid, startedAt });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(file, body, { flag: "wx" });
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const held = readLock(file);
    if (held && deps.processAlive(held.pid)) {
      const current = await deps.processStartTime(held.pid);
      if (current === null || String(current) === String(held.startedAt)) {
        throw new AppError("internal", "browser_unavailable", LOCK_IN_USE);
      }
    }
    rmSync(file, { force: true });
  }
  throw new AppError("internal", "browser_unavailable", LOCK_IN_USE);
}

export function releaseLock(profile: string): void {
  rmSync(lockFile(profile), { force: true });
}

/** Closes browsers left with `--user-data-dir=<profile>` (owner gone); returns how many were killed. */
export async function killStaleBrowsers(
  profile: string,
  deps: { find(sub: string): Promise<{ pid: number }[]> | { pid: number }[]; kill(pid: number): Promise<void> },
): Promise<number> {
  const found = await deps.find(`--user-data-dir=${profile}`);
  let killed = 0;
  for (const p of found) {
    try {
      await deps.kill(p.pid);
      killed++;
    } catch {
      // already gone
    }
  }
  return killed;
}
