// g19: module wiring (../module.ts, g19 only) and integration tests. Spec: dashboard.md L20, L83-85, L261-273, L280-290; lifecycle.md L28, L49, L111.
import { notImplemented } from "../skeleton";
import type { DashboardSource, PanelKind } from "../types";

/** Every source, `pr`/`rc` merged into `github-prs` and the ticket actions into `tickets`. */
export function dashboardSources(): DashboardSource[] {
  return notImplemented("g19");
}
/** Every kind of the catalog. */
export function dashboardKinds(): PanelKind[] {
  return notImplemented("g19");
}
/** Hooks P3 calls: `environment.changed` published. */
export const dashboardHooks: { environmentChanged(id: string): Promise<void> } = {
  environmentChanged: () => notImplemented("g19"),
};
