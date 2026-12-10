// g5: the BrowserService: lazy start, stop, events, clipboard, waiting toast, profile warning and size, clearSiteData, restore.
// Spec: browser.md L282-298 (§ Launch and lifetime: start order L285), L20-73 (waiting toast L64-66), L277-281 (downloads),
// lifecycle.md L41-53 (shutdown: browser stops), L76, L87-88, L102 (restore and death).
// Seams: cdp `launchBrowser(opts: LaunchOptions)` launch.ts:259, `createConnection(transport)` connection.ts:15, `createTabs(client, {onAttach, ignoreContext, sessions})` tabs.ts:60,
// `watchPage` page.ts:86, `watchDownloads` :112, `watchCertificateErrors` :148, `createClipboardReader(client, onContext)` clipboard.ts:19,
// `createInterceptor` intercept.ts:82, `applyEmulation` emulation.ts:86; g2 `createRegistry`, g3 `createEventStore`, g4 lock/executable/saved tabs.
// OLD: kedalion/packages/view-browser/src/server/service.ts L287-478, L652-666.
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g36-browser-service.md (Step 5).
import { notImplemented } from "../skeleton";
import type { BrowserService, BrowserServiceDeps } from "../types";

/** Test seams: fake launch and CDP client. Production leaves them unset. */
export interface ServiceHooks {
  launch?: (opts: import("@kedalion/cdp").LaunchOptions) => Promise<import("@kedalion/cdp").LaunchedBrowser>;
  connect?: (b: import("@kedalion/cdp").LaunchedBrowser) => import("@kedalion/cdp").CdpClient;
}

export function createBrowserService(_deps: BrowserServiceDeps, _hooks?: ServiceHooks): BrowserService {
  return notImplemented("g5");
}
