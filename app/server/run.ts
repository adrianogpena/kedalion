// g9: argv, boot wiring, the smoke assertion. `app/server/main.ts` (g9) is the entry that calls `run`.
// Spec: app.md L321-331 (commands and launch); lifecycle.md L14-36 (startup order and errors).
import type { BootResult } from "@kedalion/core";
import type { ShellHost } from "@kedalion/platform/shell-host";
import { notImplemented, type AppFlags, type AppOptions } from "./types";

export interface RunResult {
  boot: BootResult;
  /** Set when the process must end now (hand-off, failure, smoke). */
  exitCode?: number;
}

export function parseArgs(_argv: string[]): { flags: AppFlags; help?: boolean; error?: string } {
  return notImplemented("g9");
}

export function run(_opts: AppOptions, _shell: ShellHost): Promise<RunResult> {
  return notImplemented("g9");
}
