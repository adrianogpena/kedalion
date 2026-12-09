import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { windowsDownloads } from "./win/known-folders";

/** `~/.kedalion`, or the env `KEDALION_HOME` when set. */
export function appHome(env: Record<string, string | undefined> = process.env): string {
  const override = env.KEDALION_HOME;
  return override ? override : join(homedir(), ".kedalion");
}

function xdgDownloads(home: string, env: Record<string, string | undefined>): string | null {
  const fromEnv = env.XDG_DOWNLOAD_DIR;
  if (fromEnv) return fromEnv;
  const file = join(env.XDG_CONFIG_HOME || join(home, ".config"), "user-dirs.dirs");
  if (!existsSync(file)) return null;
  try {
    const m = /^\s*XDG_DOWNLOAD_DIR\s*=\s*"([^"]+)"/m.exec(readFileSync(file, "utf8"));
    if (!m?.[1]) return null;
    return m[1].replace(/^\$HOME(?=\/|$)/, home);
  } catch {
    return null;
  }
}

/** The Downloads folder: Windows known folder, `~/Downloads` on macOS, the XDG dir else `~/Downloads` on Linux. */
export function downloads(opts: { platform?: NodeJS.Platform; home?: string; env?: Record<string, string | undefined> } = {}): string {
  const platform = opts.platform ?? process.platform;
  const home = opts.home ?? homedir();
  const fallback = join(home, "Downloads");
  if (platform === "win32") return windowsDownloads() ?? fallback;
  if (platform === "linux") return xdgDownloads(home, opts.env ?? process.env) ?? fallback;
  return fallback;
}
