import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Env = Record<string, string | undefined>;

export function defaultHome(): string {
  return join(homedir(), ".kedalion");
}

export function dataHome(env: Env): string {
  return env.KEDALION_HOME ? env.KEDALION_HOME : defaultHome();
}

export function conhostPath(env: Env): string {
  return join(env.SystemRoot ?? env.windir ?? "C:\\Windows", "System32", "conhost.exe");
}

export function startMenuDir(env: Env): string {
  return join(env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs");
}

/** `%USERPROFILE%\Desktop`, or the OneDrive one when only that exists. */
export function desktopDir(env: Env): string {
  const profile = env.USERPROFILE ?? homedir();
  const plain = join(profile, "Desktop");
  const oneDrive = join(env.OneDrive ?? join(profile, "OneDrive"), "Desktop");
  return !existsSync(plain) && existsSync(oneDrive) ? oneDrive : plain;
}
