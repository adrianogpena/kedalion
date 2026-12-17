// g10: statusline wrapper script text, launcher files, installer.
// Spec: agents.md L135-147 (§ Statusline wrapper and installer).
// OLD: kedalion/packages/view-agents/src/statusline/script.mjs.txt, statusline/index.ts, server/statusline-install.ts and tests.
import { createInstaller, type InstallerDeps } from "../statusline/install";
import { STATUSLINE_SCRIPT, STATUSLINE_SCRIPT_FILE } from "../statusline/script-text";

export { launcherFile, launcherText, writeStatuslineFiles } from "../statusline/launcher";
export { STATUSLINE_SCRIPT_FILE };

export type InstallError = "unknownAccount" | "notRegistered" | "sharedSettings" | "invalidSettings" | "writeFailed";

export interface StatuslineStatus {
  installed: boolean;
  previous: string | null;
}

export interface StatuslineInstaller {
  install(account: string): Promise<{ ok: true } | { ok: false; error: InstallError }>;
  uninstall(account: string): Promise<{ ok: true } | { ok: false; error: InstallError }>;
  status(account: string): Promise<StatuslineStatus>;
  /** Startup repair before collectors start (agents.md § Startup positions). */
  fixUp(): Promise<void>;
  /** Drops the state entry of a deleted account. */
  forget(account: string): Promise<void>;
}

export function statuslineScript(): string {
  return STATUSLINE_SCRIPT;
}

/**
 * Files live in `<home>/statusline/`; the spool the ingest reads is `<home>/statusline/spool/spool.jsonl`.
 * `register` allows a data home other than `defaultHome` (default `appHome()`); otherwise install/uninstall give `notRegistered`.
 */
export function createStatuslineInstaller(deps: {
  home: string;
  accountDir(account: string): string | undefined;
  execPath: string;
  platform?: NodeJS.Platform;
  register?: boolean;
  defaultHome?: string;
  /** The folder `~` stands for; defaults to the OS home folder. */
  userHome?: string;
  now?: () => Date;
}): StatuslineInstaller {
  const full: InstallerDeps = deps;
  return createInstaller(full);
}
