import { AppError } from "@kedalion/contract";
import { decodeClientMessage } from "@kedalion/contract/terminal-protocol";
import type { SocketUpgrade } from "@kedalion/core";
import type { Sessions, Sink, ViewKind } from "./sessions";

export interface SocketLike {
  data: unknown;
  send(data: string | Uint8Array): number;
  close(code?: number, reason?: string): void;
  getBufferedAmount(): number;
}

export interface TicketPort {
  issue(): string;
}

export interface Binding {
  session: string;
  view: ViewKind;
}

const TICKET_TTL_MS = 30_000;
const MAX_BINDINGS = 32;

let ticketPort: TicketPort | undefined;

/** The core's ticket issuer (`auth.issueTicket`); filled at boot. */
export function setTicketPort(p: TicketPort): void {
  ticketPort = p;
}

export function getTicketPort(): TicketPort {
  if (!ticketPort) throw new AppError("internal", "notReady", "The terminal socket is not ready.");
  return ticketPort;
}

const bindings = new Map<string, { binding: Binding; expires: number }>();

/** Ties an issued ticket to {session, view}; the socket upgrade for that ticket attaches there. */
export function bind(ticket: string, binding: Binding, now = Date.now()): void {
  for (const [t, b] of bindings) if (b.expires <= now) bindings.delete(t);
  while (bindings.size >= MAX_BINDINGS) {
    const oldest = bindings.keys().next().value;
    if (oldest === undefined) break;
    bindings.delete(oldest);
  }
  bindings.set(ticket, { binding, expires: now + TICKET_TTL_MS });
}

function take(ticket: string | null, now = Date.now()): Binding | null {
  if (!ticket) return null;
  const b = bindings.get(ticket);
  if (!b) return null;
  bindings.delete(ticket);
  return b.expires > now ? b.binding : null;
}

export interface TerminalSocket {
  upgrade: SocketUpgrade;
  handler: {
    open(ws: SocketLike): void;
    message(ws: SocketLike, data: string | ArrayBuffer | Uint8Array): void;
    close(ws: SocketLike): void;
  };
}

interface Attached {
  session: string;
  sink: Sink;
  decoder: TextDecoder;
}

export function createTerminalSocket({ sessions, tickets }: { sessions: Sessions; tickets: TicketPort }): TerminalSocket {
  setTicketPort(tickets);
  const attached = new WeakMap<SocketLike, Attached>();

  const upgrade: SocketUpgrade = (req, server) => {
    const binding = take(new URL(req.url).searchParams.get("t"));
    if (!binding) return new Response("Invalid or expired socket ticket.", { status: 401 });
    const ok = (server as { upgrade(req: Request, opts: { data: Binding }): boolean }).upgrade(req, { data: binding });
    return ok ? undefined : new Response("Upgrade failed.", { status: 400 });
  };

  return {
    upgrade,
    handler: {
      open(ws) {
        const { session, view } = ws.data as Binding;
        const sink: Sink = {
          send: (data) => void ws.send(data),
          bufferedAmount: () => ws.getBufferedAmount(),
          close: (code, reason) => ws.close(code, reason),
        };
        attached.set(ws, { session, sink, decoder: new TextDecoder() });
        try {
          sessions.attach(session, sink, view);
        } catch (e) {
          attached.delete(ws);
          if (e instanceof AppError && e.code === "terminalSession") ws.close(1008, "noSession");
          else ws.close(1011, "error");
        }
      },
      message(ws, data) {
        const a = attached.get(ws);
        if (!a) return;
        const msg = decodeClientMessage(data);
        if (!msg) return;
        if (msg.kind === "input") {
          sessions.write(a.session, a.decoder.decode(msg.data, { stream: true }), a.sink);
          return;
        }
        const c = msg.msg;
        if (c.type === "resize") sessions.resize(a.session, c.cols, c.rows, a.sink);
        else if (c.type === "clear") sessions.clear(a.session, a.sink);
        else if (c.type === "close") sessions.close(a.session, a.sink);
      },
      close(ws) {
        const a = attached.get(ws);
        if (!a) return;
        attached.delete(ws);
        sessions.detach(a.session, a.sink);
      },
    },
  };
}
