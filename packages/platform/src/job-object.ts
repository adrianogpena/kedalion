import { joinKillOnCloseJob, releaseKillOnCloseJob } from "./win/job-object";

/**
 * Windows: puts the app process in a kill-on-close Job Object so every child dies with it.
 * Elsewhere a no-op (the macOS reaper is a separate piece). Returns true when a job was joined.
 */
export function attachJobObject(platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return false;
  joinKillOnCloseJob();
  return true;
}

/** Starts `argv` so that it outlives this process. Call only when about to exit. */
export function spawnSurvivor(argv: string[]): void {
  if (process.platform === "win32") releaseKillOnCloseJob();
  Bun.spawn(argv, { stdio: ["ignore", "ignore", "ignore"], windowsHide: true, detached: true }).unref();
}
