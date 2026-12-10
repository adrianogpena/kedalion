// g13: network, HAR export, intercept, cookies, storage, emulation tools. Spec: browser.md L124-134 (§ Network, HAR and intercept),
// L150-163 (§ Cookies, storage and emulation). Real cdp: logs.ts NetworkLog :260, intercept.ts `InterceptRule` :3, storage.ts :48-82, emulation.ts :51, :86;
// g3 `writeHar`. OLD: kedalion/packages/view-browser/src/server/mcp/tools-state.ts (225 lines), tools-page.ts network part, netview in OLD routes.ts.
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g41-browser-tools-debug.md (Steps 3-5).
import type { NetworkEntry } from "@kedalion/cdp";
import type { AnyTool } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { PageToolDeps } from "../types";

/** One network line (also used by the UI route of g16). */
export function networkLine(_e: NetworkEntry, _opts?: { compact?: boolean }): string {
  return notImplemented("g13");
}
/** browser_network, browser_network_detail, browser_network_mark, browser_preserve_logs, browser_export_har, browser_intercept. */
export function createNetworkTools(_deps: PageToolDeps): AnyTool[] {
  return notImplemented("g13");
}
/** browser_cookies, browser_cookie_set, browser_cookies_clear, browser_storage, browser_storage_set, browser_storage_clear, browser_emulate. */
export function createStateTools(_deps: PageToolDeps): AnyTool[] {
  return notImplemented("g13");
}
