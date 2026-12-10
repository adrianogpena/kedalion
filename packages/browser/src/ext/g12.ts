// g12: debugger and trace tools. Spec: browser.md L135-149 (§ Debugger and trace). Pause state feeds `service.setPausedProbe`.
// Seam: trace needs the browser-level client and `<home>` -> `service.client()`, `service.home()` (types.ts).
// OLD: kedalion/packages/view-browser/src/server/mcp/tools-debug.ts (324 lines), debug-state.ts (120 lines).
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g41-browser-tools-debug.md (Steps 1-2).
import type { CdpSession } from "@kedalion/cdp";
import type { AnyTool } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { PageToolDeps } from "../types";

export interface DebugState {
  attach(tabId: string, session: CdpSession): Promise<void>;
  drop(tabId: string): void;
  paused(tabId: string): boolean;
}
export function createDebugState(): DebugState {
  return notImplemented("g12");
}
/** browser_breakpoint_set/list/remove, browser_debugger_pause/step/state/eval, browser_scripts, browser_trace_start/stop. */
export function createDebugTools(_state: DebugState, _deps: PageToolDeps): AnyTool[] {
  return notImplemented("g12");
}
