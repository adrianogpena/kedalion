/**
 * The Dashboard view package (P4b-1). Shared barrel: fillers add exports only in their `ext/g<N>.ts`.
 * `registerDashboardView` is filled by g11, which replaces the P4a placeholder (app/web/src/views.ts).
 */
import { registerView } from "../../ui/src/core/registry";
import "./css/calendar-misc.css";
import "./css/dialogs.css";
import "./css/feeds-daily.css";
import "./css/github-jira.css";
import "./css/host.css";
import "./css/ops.css";
import "./css/settings.css";
import "./css/tickets.css";
import { dialogs } from "./ext/g4";
import { registerGithubJiraPanels } from "./ext/g5";
import { registerTicketsPanel } from "./ext/g6";
import { registerOpsPanels } from "./ext/g7";
import { registerFeedsDailyPanels } from "./ext/g8";
import { registerCalendarMiscPanels } from "./ext/g9";
import { registerDashboardSettings } from "./ext/g10";
import { mountDashboard } from "./ext/g3";
import { dashboardSettingsStrings as settingsStrings } from "@kedalion/strings";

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
  const offs = [
    registerGithubJiraPanels(),
    registerTicketsPanel(),
    registerOpsPanels(),
    registerFeedsDailyPanels(),
    registerCalendarMiscPanels(),
    registerDashboardSettings(),
    registerView({ id: "dashboard", title: settingsStrings.pageTitle, icon: "dashboard-eye", mount: (el) => mountDashboard(el, { dialogs }) }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
