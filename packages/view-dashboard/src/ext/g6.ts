/**
 * g6: Tickets panel (board, cards, drift, stages, dialogs, notes) and side panel `ticket`. Spec dashboard.md L145-172.
 * Mock: dashboard-panels.js:149-185, 412-436; dashboard.js:338-355; dashboard-data.js:15-19, 228-243.
 */
import { panelRenderer } from "../panels/tickets/board";
import { sideRenderer } from "../panels/tickets/side";
import { registerPanel, registerSide } from "../registry";

export { addTicketDialog, aliasDialog, editTicketDialog, ignoredDialog, linkPodsDialog, removeDialog, trackDialog } from "../panels/tickets/dialogs";

/** Registers the `tickets` renderer and the `ticket` side panel. */
export function registerTicketsPanel(): () => void {
  const offs = [registerPanel(panelRenderer), registerSide(sideRenderer)];
  return () => {
    for (const off of offs) off();
  };
}
