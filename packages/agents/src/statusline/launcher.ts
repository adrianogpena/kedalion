import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STATUSLINE_SCRIPT, STATUSLINE_SCRIPT_FILE } from "./script-text";

export const launcherFile = (platform: NodeJS.Platform = process.platform) => (platform === "win32" ? "statusline.cmd" : "statusline.sh");

/** Launcher text: runs the script with the recorded runtime; prints nothing and exits 0 when that runtime is gone. */
export function launcherText(execPath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    return ["@echo off", `if not exist "${execPath}" exit /b 0`, `"${execPath}" "%~dp0${STATUSLINE_SCRIPT_FILE}" %*`, ""].join("\r\n");
  }
  return ["#!/bin/sh", `[ -e "${execPath}" ] || exit 0`, `exec "${execPath}" "$(dirname "$0")/${STATUSLINE_SCRIPT_FILE}" "$@"`, ""].join("\n");
}

/** Writes the script and the launcher into `dir` (overwrites); returns the launcher path. */
export function writeStatuslineFiles(dir: string, execPath: string, platform: NodeJS.Platform = process.platform): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, STATUSLINE_SCRIPT_FILE), STATUSLINE_SCRIPT);
  const launcher = join(dir, launcherFile(platform));
  writeFileSync(launcher, launcherText(execPath, platform));
  if (platform !== "win32") chmodSync(launcher, 0o755);
  return launcher;
}
