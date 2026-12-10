// g9: acting tools and their locator/actionability support. Spec: browser.md L34-63 (§ Tool mechanics: locators, actionability, effect report),
// L102-114 (§ Acting tools). OLD: kedalion/packages/view-browser/src/server/mcp/tools-act.ts (392 lines), effects.ts.
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g39-browser-tools-act.md (Steps 1-2).
import type { CdpSession } from "@kedalion/cdp";
import type { AnyTool } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { PageToolDeps } from "../types";

export interface Located {
  ref: string;
  desc: string;
  objectId?: string;
}
/** text | ref | selector | label | target | x/y, with optional scope; throws not_found / ambiguous / invalid_args. */
export function locate(_session: CdpSession, _by: Record<string, unknown>, _opts?: { scope?: string; field?: boolean }): Promise<Located> {
  return notImplemented("g9");
}
/** Polls every 100 ms until visible, uncovered and still; throws not_actionable after timeoutMs. */
export function waitActionable(_session: CdpSession, _el: Located, _timeoutMs: number): Promise<{ x: number; y: number }> {
  return notImplemented("g9");
}
/** browser_click, browser_type, browser_fill, browser_select, browser_expand, browser_target, ... (rows of § Acting tools). */
export function createActTools(_deps: PageToolDeps): AnyTool[] {
  return notImplemented("g9");
}
