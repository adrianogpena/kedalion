// g11: content and file tools: browser_extract (incl. recipe), browser_image, browser_download, browser_crawl, resource helpers.
// Spec: browser.md L115-123 (§ Content and file tools), L213-224 (extract recipe), L277-281 (§ Downloads and save folders), L370-382 (§ File addresses).
// OLD: kedalion/packages/view-browser/src/server/mcp/tools-content.ts (395 lines), resource.ts (163 lines).
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g40-browser-tools-content.md (Steps 1-2).
import type { CdpSession } from "@kedalion/cdp";
import type { AnyTool } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { PageToolDeps } from "../types";
import type { BrowserStores } from "./g1";

/** Fetches a resource through the page's session (cookies kept); `{bytes, mime}`. */
export function fetchResource(_session: CdpSession, _url: string, _opts?: { maxBytes?: number; signal?: AbortSignal }): Promise<{ bytes: Uint8Array; mime: string }> {
  return notImplemented("g11");
}
/** browser_extract, browser_image, browser_download, browser_crawl. */
export function createContentTools(_stores: BrowserStores, _deps: PageToolDeps): AnyTool[] {
  return notImplemented("g11");
}
