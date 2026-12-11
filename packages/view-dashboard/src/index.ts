/**
 * The Dashboard view package (P4b-1). Shared barrel: fillers add exports only in their `ext/g<N>.ts`.
 * `registerDashboardView` is filled by g11, which replaces the P4a placeholder (app/web/src/views.ts).
 */
import { notImplemented } from "./skeleton";

export { api } from "./api";
export { registerPanel, registerSide, panelRenderer, sideRenderer, registeredKinds } from "./registry";
export type * from "./types";
export { subscribeSource, mountDashboard } from "./ext/g3";
export { dialogs } from "./ext/g4";
export { registerGithubJiraPanels } from "./ext/g5";
export { registerTicketsPanel } from "./ext/g6";
export { registerOpsPanels } from "./ext/g7";
export { registerFeedsDailyPanels } from "./ext/g8";
export { registerCalendarMiscPanels } from "./ext/g9";
export { registerDashboardSettings } from "./ext/g10";

/** Registers every panel family, the Settings page and the view `dashboard` (icon `dashboard-eye`). Returns the unregister. */
export function registerDashboardView(): () => void {
  return notImplemented("g11");
}
