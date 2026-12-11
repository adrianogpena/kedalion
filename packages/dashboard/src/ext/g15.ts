// g15: feeds and misc. Spec: dashboard.md L27 (rest-environments), L215-221, L239-246. OLD: kedalion/packages/view-grid/src/panels/feeds/{weather,rss,opml,currencies,server}.ts,
// panels/misc/{health,system,lines,server}.ts. Code goes in ../feeds/ and ../misc/.
import { notImplemented } from "../skeleton";
import type { DashboardSource, PanelKind } from "../types";

/** `weather`, `weather-places`, `rss`, `exchange-rate` (action `history` only: its data is the collectors source `fx`). */
export function feedSources(): DashboardSource[] {
  return notImplemented("g15");
}
export function feedKinds(): PanelKind[] {
  return notImplemented("g15");
}
/** `url-health`, `json-metric`, `system`, `rest-environments`. */
export function miscSources(): DashboardSource[] {
  return notImplemented("g15");
}
/** Plus the kinds without a source: `links`, `notes`, `notification-log`. */
export function miscKinds(): PanelKind[] {
  return notImplemented("g15");
}
