// g11: Tickets source. Spec: dashboard.md L151, L157, L162-164, L171, L85-88. OLD: kedalion/packages/view-grid/src/panels/tickets/server.ts L261-357.
// Code goes in ../tickets-source/.
import { notImplemented } from "../skeleton";
import type { DashboardRuntime, DashboardSource, PanelKind } from "../types";

/** `tickets` (without its actions, g12) and `ticket-keys`. Data of `ticket-keys`: `{keys: string[], prefixes: string[]}`. */
export function ticketSources(): DashboardSource[] {
  return notImplemented("g11");
}
export function ticketKinds(): PanelKind[] {
  return notImplemented("g11");
}
/** The app-lifetime subscriber of `tickets`; `sync()` runs after layout and ticket changes. */
export function startTickets(_rt: DashboardRuntime): { sync(): void; stop(): void } {
  return notImplemented("g11");
}
