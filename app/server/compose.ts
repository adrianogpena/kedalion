// g4: builds every long-lived object of the process from options; opens nothing but the log and config.json.
// Spec: lifecycle.md L14-32 (startup order), app.md L14-24 (settings file), L65-85 (approvals), L229-244 (record stores, core tables),
// L268-278 (toasts and notifications); process.md (module tiers); redesign.md L81-88 (transport, threat model, logging).
import type { ModuleDef } from "@kedalion/core";
import type { ShellHost } from "@kedalion/platform/shell-host";
import { notImplemented, type App, type AppOptions } from "./types";

/** Every module in start order: core and store first, files before git, data before sql, collectors and terminal after the modules they scan. */
export function appModules(): ModuleDef[] {
  return notImplemented("g4");
}

export function compose(_opts: AppOptions): App {
  return notImplemented("g4");
}

/** Boot hooks that need no window: approvals load, worker, mcp, statusline, files, agents (see conventions.md). */
export function composeHooks(_app: App, _shell?: ShellHost): Record<string, () => void | Promise<void>> {
  return notImplemented("g4");
}
