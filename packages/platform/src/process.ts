import { spawn, spawnSync } from "node:child_process";
import { windowsCommandLine, windowsPids, windowsProcessStartTime } from "./win/process";

export interface FoundProcess {
  pid: number;
  startTime: string | undefined;
}

function killPosix(pid: number): void {
  try {
    process.kill(-pid);
    return;
  } catch {
    // not a group leader
  }
  try {
    process.kill(pid);
  } catch {
    // already gone
  }
}

/**
 * Kills a process and everything it spawned. Windows: `taskkill /PID n /T /F`; elsewhere the
 * process group (children started `detached` lead their own), then the process.
 */
export function killTree(pid: number): void {
  if (process.platform === "win32") {
    const child = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } else {
    killPosix(pid);
  }
}

/** `killTree` that returns once the tree is gone, e.g. right before `process.exit`. */
export function killTreeSync(pid: number): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    killPosix(pid);
  }
}

/** Polls `url` every 200 ms until any HTTP answer. True then, false after `timeoutMs`. */
export async function waitForUrl(url: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
      return true;
    } catch {
      await Bun.sleep(200);
    }
  }
  return false;
}

/** True when the pid exists; a process we may not signal (EPERM) counts as alive. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Start time of a process: Windows a FILETIME string, elsewhere the `ps` `lstart` text; undefined when unreadable. */
export function processStartTime(pid: number): string | undefined {
  if (process.platform === "win32") return windowsProcessStartTime(pid);
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" });
  const text = r.status === 0 ? r.stdout.trim() : "";
  return text === "" ? undefined : text;
}

/** Processes whose command line contains `substring` (this process excluded). */
export function findProcessesByCommandLine(substring: string): FoundProcess[] {
  const found: FoundProcess[] = [];
  if (process.platform === "win32") {
    for (const pid of windowsPids()) {
      if (pid === process.pid) continue;
      const line = windowsCommandLine(pid);
      if (line?.includes(substring)) found.push({ pid, startTime: windowsProcessStartTime(pid) });
    }
    return found;
  }
  const r = spawnSync("ps", ["-ww", "-o", "pid=,args="], { encoding: "utf8" });
  if (r.status !== 0) return found;
  for (const row of r.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(row);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid === process.pid || pid === r.pid) continue;
    if (m[2]!.includes(substring)) found.push({ pid, startTime: processStartTime(pid) });
  }
  return found;
}
