import type { TicketBinding } from "./socket-types";

const TICKET_TTL_MS = 30_000;
const MAX_BINDINGS = 64;

export interface TicketStore {
  bind(ticket: string, binding: TicketBinding): void;
  /** The binding of a ticket, once; null when unknown, used or expired. */
  take(ticket: string | null): TicketBinding | null;
}

/** Ties tickets issued by the core to what they open (the pattern of the terminal socket's `bind`). */
export function createTicketStore(now: () => number = Date.now): TicketStore {
  const bindings = new Map<string, { binding: TicketBinding; expires: number }>();
  return {
    bind(ticket, binding) {
      const t = now();
      for (const [k, b] of bindings) if (b.expires <= t) bindings.delete(k);
      while (bindings.size >= MAX_BINDINGS) {
        const oldest = bindings.keys().next().value;
        if (oldest === undefined) break;
        bindings.delete(oldest);
      }
      bindings.set(ticket, { binding, expires: t + TICKET_TTL_MS });
    },
    take(ticket) {
      if (!ticket) return null;
      const b = bindings.get(ticket);
      if (!b) return null;
      bindings.delete(ticket);
      return b.expires > now() ? b.binding : null;
    },
  };
}
