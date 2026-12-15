/**
 * g10: Settings page "Dashboard" (rows of `dashboard.*`) and its Connections section. Spec dashboard.md L40-81.
 * Connections is the child page `dashboard.connections` (the Settings shell renders a page either from schema rows or from a mount).
 */
import { registerSettingsPage } from "../../../ui/src/core/registry";
import { registerRowExtras } from "../../../ui/src/settings/row-extras";
import { mountConnections } from "../settings/connections";
import { dashboardExtras } from "../settings/rows";
import { dashboardSettingsStrings as S } from "@kedalion/strings";

export const DASHBOARD_PAGE = "dashboard";
export const CONNECTIONS_PAGE = "dashboard.connections";

/** Registers the Settings page `dashboard` (row extras + Connections). Returns the unregister. */
export function registerDashboardSettings(): () => void {
  const offs = [
    registerRowExtras(dashboardExtras()),
    registerSettingsPage({ id: DASHBOARD_PAGE, title: S.pageTitle }),
    registerSettingsPage({ id: CONNECTIONS_PAGE, title: S.connectionsTitle, parent: DASHBOARD_PAGE, mount: mountConnections }),
  ];
  return () => {
    for (const o of offs) o();
  };
}
