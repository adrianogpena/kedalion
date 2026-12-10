import type { RouteImpl } from "@kedalion/core";
import type { RouteDeps } from "./deps";
import { siteRoutes } from "./site";
import { stateRoutes } from "./state";
import { tabRoutes } from "./tabs";

export type { RouteDeps } from "./deps";
export { RULE_DELAY_MAX_MS } from "./tabs";

/** Every `browser.*` UI route (static; the getters of `deps` are read per call). */
export function createBrowserRoutes(deps: RouteDeps): RouteImpl[] {
  return [...tabRoutes(deps), ...stateRoutes(deps), ...siteRoutes(deps)];
}
