import { chmodSync } from "node:fs";
import { userInfo } from "node:os";

export interface FilePermsDeps {
  platform?: NodeJS.Platform;
  user?: () => string;
  spawn?: (argv: string[]) => { exitCode: number | null; stderr: string };
}

function defaultSpawn(argv: string[]) {
  const p = Bun.spawnSync(argv, { stdout: "ignore", stderr: "pipe", windowsHide: true });
  return { exitCode: p.exitCode, stderr: p.stderr.toString() };
}

/** Makes `file` readable by the current user only: Windows `icacls` (argv, no shell), else `chmod 600`. */
export function restrict(file: string, deps: FilePermsDeps = {}): void {
  if ((deps.platform ?? process.platform) === "win32") {
    const user = (deps.user ?? (() => userInfo().username))();
    const r = (deps.spawn ?? defaultSpawn)(["icacls", file, "/inheritance:r", "/grant:r", `${user}:F`]);
    if (r.exitCode !== 0) throw new Error(`icacls failed: ${r.stderr.trim()}`);
    return;
  }
  chmodSync(file, 0o600);
}
