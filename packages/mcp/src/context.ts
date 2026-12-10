import type { ModuleContext, ModuleLog } from "@kedalion/core";

export interface ToolCaller {
  launchId: string | null;
  projectId: string | null;
}

/** The `ctx` every tool handler gets (type handlers with it). */
export interface ToolCtx {
  mctx: ModuleContext;
  /** The `tool_call` row id of this call. */
  callId: string;
  signal: AbortSignal;
  caller: ToolCaller;
  log: ModuleLog;
}

let projectOf: (launchId: string) => string | null = () => null;
let startedAtOf: (launchId: string) => number | null = () => null;

/** Filled by `data`: the launch `cwd` matched to a core project; null for no match. */
export function setCallerResolver(fn: (launchId: string) => string | null): void {
  projectOf = fn;
}

/** Filled by `agents`: when a launch began (ms), null if unknown; used for the stale-token text. */
export function setLaunchStartResolver(fn: (launchId: string) => number | null): void {
  startedAtOf = fn;
}

export const resolveProject = (launchId: string): string | null => projectOf(launchId);
export const launchStartedAt = (launchId: string): number | null => startedAtOf(launchId);
