// g16: UI RPC routes `browser.*`. Spec: browser.md L389-402 (§ UI RPC and sockets: routes, limits, error codes), L383-388 (§ Link routing),
// L370-382 (§ File addresses, for browser.openFile). Real: contract `route({id, input, output, stream?, bodyCap?})` (rpc.ts); core `RouteImpl` http.ts:12-24;
// files `getFiles(): FilesService` files-service.ts:55 (`rootOfPath`, `fs.locate`). Static routes over a getter (pattern core/src/module.ts:9-25).
// OLD: kedalion/packages/view-browser/src/server/routes.ts (342 lines).
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g52-browser-module.md (Step 1).
// Code in ../routes; this file is the exported surface.
import type { RouteImpl } from "@kedalion/core";
import { createBrowserRoutes, type RouteDeps } from "../routes";

export type { RouteDeps } from "../routes";
export { RULE_DELAY_MAX_MS } from "../routes";

export function browserRoutes(deps: RouteDeps): RouteImpl[] {
  return createBrowserRoutes(deps);
}
