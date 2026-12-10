// g17: module wiring (packages/browser/src/module.ts, g17 only), tool set, integration tests, opt-in real-browser smoke.
// Spec: browser.md L245-253 (readOnlyHint list), L403-435 (§ Port list, § Not ported, § From the brief); lifecycle.md L41-53 (quit: browser stops,
// browser_step rows deleted on clean quit), L76, L87-88 (restore); mcp-data.md L53 (one registry, server key kedalion-browser: module id "browser").
// Real: core `defineModule` registry.ts:55 (tools need readOnlyHint), ModuleDef registry.ts:34; mcp `setInstructions` status.ts:8.
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g52-browser-module.md (Step 2).
import type { AnyTool } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { PageToolDeps } from "../types";

/** All browser MCP tools (acting tools wrapped by the step log), in a stable order. */
export function browserToolSet(_deps: PageToolDeps): AnyTool[] {
  return notImplemented("g17");
}
