// g12: Tickets actions, notes, query files, templates. Spec: dashboard.md L25, L161, L164, L166-169. OLD: kedalion/packages/view-grid/src/panels/tickets/server.ts
// L46-152, L204-256, L358-526, note-templates.ts. Code goes in ../tickets-actions/.
import { notImplemented } from "../skeleton";
import type { DashboardRuntime, SourceAction } from "../types";

/** Every action of L166, `pr` and `rc` included (from g8). */
export function ticketActions(): Record<string, SourceAction> {
  return notImplemented("g12");
}
/** Registers `rt.ticketsRoot` with `ctx.files.registerRoot` when the folder exists. */
export function registerTicketsRoot(_rt: DashboardRuntime): Promise<void> {
  return notImplemented("g12");
}
