import { PlatformError } from "./vault";
import { windowsTrash } from "./win/trash";

export interface TrashDeps {
  /** Moves one absolute path to the recycle bin. */
  trashOne: (path: string) => Promise<void>;
}

const failed = (detail?: string) => new PlatformError("trashFailed", "Couldn't move to the Recycle Bin.", detail);
const unavailable = (detail?: string) => new PlatformError("trashUnavailable", "No recycle bin is available on this system.", detail);

async function run(argv: string[]): Promise<void> {
  let stderr: string;
  let code: number;
  let timedOut = false;
  try {
    const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true });
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, 60_000);
    [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    clearTimeout(timer);
  } catch (err) {
    throw unavailable((err as Error).message);
  }
  if (timedOut) throw failed("Timed out.");
  if (code !== 0) throw failed(stderr.trim());
}

async function trashOne(path: string): Promise<void> {
  if (process.platform === "win32") {
    try {
      windowsTrash(path);
    } catch (err) {
      throw failed((err as Error).message);
    }
    return;
  }
  if (process.platform === "darwin") {
    const lines = ["on run argv", 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', "end run"];
    return run(["osascript", ...lines.flatMap((line) => ["-e", line]), path]);
  }
  if (process.platform === "linux") return run(["gio", "trash", path]);
  throw unavailable();
}

/**
 * Moves the absolute `paths` to the OS recycle bin, one awaited call per path, in order, stopping at the first
 * failure (several paths: the detail lists `Moved:` and `Not moved:`). Never falls back to a permanent delete.
 */
export async function moveToTrash(paths: string[], deps: TrashDeps = { trashOne }): Promise<void> {
  const moved: string[] = [];
  for (const path of paths) {
    try {
      await deps.trashOne(path);
    } catch (err) {
      const reason = err instanceof PlatformError ? err : failed((err as Error).message);
      if (paths.length === 1) throw reason;
      const detail = `${reason.detail ?? reason.message}\nMoved: ${moved.join(", ") || "(none)"}\nNot moved: ${paths.slice(moved.length).join(", ")}`;
      throw reason.code === "trashUnavailable" ? unavailable(detail) : failed(detail);
    }
    moved.push(path);
  }
}
