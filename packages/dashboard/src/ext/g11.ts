// g11: Tickets source. Spec: dashboard.md L151, L157, L162-164, L171, L85-88. OLD: kedalion/packages/view-grid/src/panels/tickets/server.ts L261-357.
// Code is in ../tickets-source/.
import { createTicketsSubscriber } from "../tickets-source/subscriber";
import { ticketKindList, ticketSourceList } from "../tickets-source/source";
import type { DashboardRuntime, DashboardSource, PanelKind } from "../types";

export { createTicketsSource, createTicketKeysSource, type TicketsData, type TicketsDeps, type TicketKeysData, type Drift } from "../tickets-source/source";

/** `tickets` (without its actions, g12) and `ticket-keys`. Data of `ticket-keys`: `{keys: string[], prefixes: string[]}`. */
export function ticketSources(): DashboardSource[] {
  return ticketSourceList();
}
export function ticketKinds(): PanelKind[] {
  return ticketKindList();
}
/** The app-lifetime subscriber of `tickets`; `sync()` runs after layout and ticket changes. */
export function startTickets(rt: DashboardRuntime): { sync(): void; stop(): void } {
  return createTicketsSubscriber(rt);
}
