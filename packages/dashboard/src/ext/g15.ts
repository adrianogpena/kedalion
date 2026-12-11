// g15: feeds and misc. Spec: dashboard.md L27 (rest-environments), L215-221, L239-246. Code lives in ../feeds/ and ../misc/.
import type { DashboardSource, PanelKind } from "../types";
import { feedKinds as feedKindList, feedSources as feedSourceList } from "../feeds/sources";
import { miscKinds as miscKindList, miscSources as miscSourceList } from "../misc/sources";
import type { SendFn } from "../misc/health";

export { parseOpml, feedUrls, parseFeed, mergeFeeds } from "../feeds/rss";
export { resetGeocodeCache } from "../feeds/sources";
export { parseLinks, parseHeaderLines } from "../misc/lines";
export { healthTone, resetHealthState } from "../misc/sources";
export { barTone } from "../misc/system";
export type { SendFn };

/** `weather`, `weather-places`, `rss`, `exchange-rate` (action `history` only: its data is the collectors source `fx`). */
export function feedSources(): DashboardSource[] {
  return feedSourceList();
}
export function feedKinds(): PanelKind[] {
  return feedKindList();
}
/** `url-health`, `json-metric`, `system`, `rest-environments`. `deps.send` replaces `@kedalion/http` `send` (tests). */
export function miscSources(deps?: { send?: SendFn }): DashboardSource[] {
  return miscSourceList(deps);
}
/** Plus the kinds without a source: `links`, `notes`, `notification-log`. */
export function miscKinds(): PanelKind[] {
  return miscKindList();
}
