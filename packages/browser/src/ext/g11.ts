// g11: content and file tools: browser_extract (incl. recipe), browser_image, browser_download, browser_crawl, resource helpers.
// Spec: browser.md L115-123 (§ Content and file tools), L213-224 (extract recipe), L277-281 (§ Downloads and save folders), L370-382 (§ File addresses).
// Implemented in ../tools/content/ (resource, extract, image, download, crawl); this file is the exported surface.
import type { AnyTool } from "@kedalion/core";
import type { PageToolDeps } from "../types";
import { createCrawlTool } from "../tools/content/crawl";
import { createDownloadTool } from "../tools/content/download";
import { createExtractTool } from "../tools/content/extract";
import { createImageTool } from "../tools/content/image";
import type { BrowserStores } from "./g1";

export { defaultPattern, matchesPattern, pageKey } from "../tools/content/crawl";
export { resolveUrl } from "../tools/content/image";
export { defaultDir, downloadAll, extFor, fetchResource, fileNameFor, sniffMime, toPng, uniqueFile } from "../tools/content/resource";
export type { Fetched, SavedFile } from "../tools/content/resource";

/** browser_extract, browser_image, browser_download, browser_crawl. */
export function createContentTools(stores: BrowserStores, deps: PageToolDeps): AnyTool[] {
  return [createExtractTool(stores), createImageTool(), createDownloadTool(), createCrawlTool(deps)];
}
