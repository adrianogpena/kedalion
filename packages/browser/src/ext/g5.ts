// g5: the BrowserService: lazy start, stop, events, clipboard, waiting toast, profile warning and size, clearSiteData, restore.
// Spec: browser.md L282-298 (§ Launch and lifetime: start order L285), L20-73 (waiting toast L64-66), L277-281 (downloads),
// lifecycle.md L41-53 (shutdown: browser stops), L76, L87-88, L102 (restore and death). Implementation in ../service/.
export { createBrowserService, formatBytes } from "../service/service";
export type { ServiceHooks } from "../service/service";
