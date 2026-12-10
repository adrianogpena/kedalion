// g8: tool helpers (caller, tab resolution, page session, addresses) + tabs/navigation and reading tools.
// Spec: browser.md L14-19 (§ Scope and shared rules), L20-33, L36-40 (address rules), L77-91 (§ Tabs and navigation tools),
// L92-101 (§ Reading tools), L370-382 (§ File addresses). Real: `ToolCtx` @kedalion/mcp/context (context.ts:9: {mctx, callId, signal, caller: {launchId, projectId}, log});
// tool results per mcp/src/registry.ts:18-27 (string | {text, hint} | {content: McpContent[]} for images).
// OLD: kedalion/packages/view-browser/src/server/mcp/tools-page.ts L51-339, L529-609; page-util.ts L19-34.
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g38-browser-tools-page.md.
import type { CdpSession } from "@kedalion/cdp";
import type { AnyTool } from "@kedalion/core";
import type { ToolCtx } from "@kedalion/mcp/context";
import { notImplemented } from "../skeleton";
import type { BrowserService, Caller, PageToolDeps, ResolveKind, TabRecord } from "../types";

export function callerOf(_ctx: ToolCtx): Caller {
  return notImplemented("g8");
}
/** getBrowserService().ready(), resolveTab, guard (dialog -> notifyWaiting). */
export function resolveTab(_ctx: ToolCtx, _tab: string | undefined, _kind: ResolveKind, _opts?: { skipGuard?: boolean }): Promise<TabRecord> {
  return notImplemented("g8");
}
export function pageSession(_ctx: ToolCtx, _tab: string | undefined, _kind: ResolveKind, _opts?: { frame?: string; skipGuard?: boolean }): Promise<{ rec: TabRecord; session: CdpSession; frameId?: string; service: BrowserService }> {
  return notImplemented("g8");
}
/** Trunc, clamp, non-finite -> fallback. */
export function clampInt(_value: unknown, _min: number, _max: number, _fallback: number): number {
  return notImplemented("g8");
}
export function normaliseAddress(_input: string, _opts: { allowFile: boolean }): string {
  return notImplemented("g8");
}
export function checkLocalFile(_url: string): Promise<void> {
  return notImplemented("g8");
}
/** browser_tabs, browser_close, browser_open, browser_navigate. */
export function createTabTools(_deps: PageToolDeps): AnyTool[] {
  return notImplemented("g8");
}
/** browser_screenshot, browser_snapshot, browser_console, browser_eval, browser_wait_for. */
export function createReadTools(_deps: PageToolDeps): AnyTool[] {
  return notImplemented("g8");
}
