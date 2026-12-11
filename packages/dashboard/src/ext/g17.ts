// g17: daily panels, meeting, spellcheck. Spec: dashboard.md L223-229, L248, L266-267, L271. OLD: kedalion/packages/view-grid/src/panels/daily/{model,server,todoist}.ts,
// panels/meeting/{model,server}.ts, panels/spellcheck/{model,server}.ts. Code goes in ../daily/, ../meeting/, ../spellcheck/.
import { notImplemented } from "../skeleton";
import type { DashboardSource, PanelKind } from "../types";

/** `meeting`, `todo`, `scratchpad`, `snippets`, `focus-timer`, `spellcheck`. */
export function dailySources(): DashboardSource[] {
  return notImplemented("g17");
}
export function dailyKinds(): PanelKind[] {
  return notImplemented("g17");
}
