import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { STATUSLINE_SCRIPT, STATUSLINE_SCRIPT_FILE } from "./script-text";

/** An empty Bun config beside the script: Bun reads it instead of the `bunfig.toml` of the current folder. */
export const BUN_CONFIG_FILE = "bunfig.toml";

export const launcherFile = (platform: NodeJS.Platform = process.platform) => (platform === "win32" ? "statusline.cmd" : "statusline.sh");

/** The version-independent path of a runtime that scoop or Homebrew installed, when it exists; else `execPath`. */
export function stableRuntime(execPath: string, exists: (file: string) => boolean = existsSync): string {
  const stable = execPath
    .replace(/([\\/]scoop[\\/]apps[\\/][^\\/]+[\\/])[^\\/]+(?=[\\/])/i, "$1current")
    .replace(/\/Cellar\/([^/]+)\/[^/]+(?=\/)/, "/opt/$1");
  return stable !== execPath && exists(stable) ? stable : execPath;
}

/** cmd.exe reads a batch file in the OEM code page: a non-ASCII home folder is written as %USERPROFILE%. */
function cmdPath(file: string, home: string): string {
  const escape = (s: string) => s.replace(/%/g, "%%");
  const inHome = file.toLowerCase().startsWith(`${home.toLowerCase()}\\`);
  return /[^\x20-\x7e]/.test(file) && inHome ? `%USERPROFILE%${escape(file.slice(home.length))}` : escape(file);
}

/**
 * Launcher text: runs the script with the recorded runtime, else with bun or node from PATH; prints nothing and exits 0 without any.
 * The PATH lookup never takes a file from the current folder, which is the user's project, and Bun runs without that folder's
 * `.env` and `bunfig.toml`: a `preload` there would run project code, and `.env` values would reach the previous command.
 */
export function launcherText(execPath: string, platform: NodeJS.Platform = process.platform, home: string = homedir()): string {
  const recordedIsNode = /^node(?:\.exe)?$/i.test(basename(execPath.replace(/\\/g, "/")));
  if (platform === "win32") {
    const bunFlags = `--no-env-file "--config=%~dp0${BUN_CONFIG_FILE}" `;
    const exe = cmdPath(execPath, home);
    const script = `"%~dp0${STATUSLINE_SCRIPT_FILE}" %*`;
    return [
      "@echo off",
      `if exist "${exe}" "${exe}" ${recordedIsNode ? "" : bunFlags}${script} & exit /b 0`,
      `for %%I in (bun.exe) do if not "%%~$PATH:I"=="" "%%~$PATH:I" ${bunFlags}${script} & exit /b 0`,
      `for %%I in (node.exe) do if not "%%~$PATH:I"=="" "%%~$PATH:I" ${script} & exit /b 0`,
      "exit /b 0",
      "",
    ].join("\r\n");
  }
  const bunFlags = `--no-env-file "--config=$(dirname "$0")/${BUN_CONFIG_FILE}" `;
  const exe = execPath.replace(/[\\"$`]/g, "\\$&");
  const script = `"$(dirname "$0")/${STATUSLINE_SCRIPT_FILE}" "$@"`;
  return [
    "#!/bin/sh",
    `[ -x "${exe}" ] && exec "${exe}" ${recordedIsNode ? "" : bunFlags}${script}`,
    `command -v bun >/dev/null 2>&1 && exec bun ${bunFlags}${script}`,
    `command -v node >/dev/null 2>&1 && exec node ${script}`,
    "exit 0",
    "",
  ].join("\n");
}

/** Replaces `file` in one step and only when its text changed: a session may be running it right now. */
function replaceFile(file: string, text: string, mode?: number): void {
  try {
    if (readFileSync(file, "utf8") === text) return;
  } catch {
    // missing: written below
  }
  const tmp = `${file}.${process.pid}.kd-tmp`;
  try {
    writeFileSync(tmp, text);
    if (mode !== undefined) chmodSync(tmp, mode);
    try {
      renameSync(tmp, file);
    } catch {
      // Windows refuses the rename while a session has the file open
      writeFileSync(file, text);
    }
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Writes the script, the Bun config and the launcher into `dir`; returns the launcher path. */
export function writeStatuslineFiles(dir: string, execPath: string, platform: NodeJS.Platform = process.platform): string {
  mkdirSync(dir, { recursive: true });
  replaceFile(join(dir, STATUSLINE_SCRIPT_FILE), STATUSLINE_SCRIPT);
  replaceFile(join(dir, BUN_CONFIG_FILE), "");
  const launcher = join(dir, launcherFile(platform));
  replaceFile(launcher, launcherText(stableRuntime(execPath), platform), platform === "win32" ? undefined : 0o755);
  return launcher;
}
