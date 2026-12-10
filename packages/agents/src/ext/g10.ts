// g10: statusline wrapper script text, launcher files, installer.
// Spec: agents.md L135-147 (§ Statusline wrapper and installer).
// OLD: kedalion/packages/view-agents/src/statusline/script.mjs.txt, statusline/index.ts, server/statusline-install.ts and tests.
import { notImplemented } from "../skeleton";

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
  return notImplemented("g10");
}

export function createStatuslineInstaller(_deps: {
  home: string;
  accountDir(account: string): string | undefined;
  execPath: string;
  platform?: NodeJS.Platform;
}): StatuslineInstaller {
  return notImplemented("g10");
}
