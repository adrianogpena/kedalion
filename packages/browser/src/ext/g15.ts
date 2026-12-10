// g15: view stream socket, input, screencast hub, DevTools relay (+ the node-free protocol types in packages/contract/src/browser-protocol.ts).
// Spec: browser.md L299-304 (§ Screencast), L305-315 (§ Embedded view), L316-325 (§ DevTools panel), L389-402 (§ UI RPC and sockets), L326-335.
// P3 mounts `upgrades()` as core `sockets`, `http()` as core `unauthenticated["/api/browser/devtools/*"]`, and routes `handler` to the Bun websocket handlers.
import { BROWSER_DEVTOOLS_ASSET_PREFIX, BROWSER_DEVTOOLS_SOCKET_PATH, BROWSER_STREAM_PATH } from "@kedalion/contract/browser-protocol";
import type { SocketUpgrade, UnauthHandler } from "@kedalion/core";
import type { BrowserService } from "../types";
import { createDevtools, type DevtoolsOptions } from "../view/devtools";
import { createScreencastHub } from "../view/screencast";
import type { SocketLike, TicketBinding } from "../view/socket-types";
import { createStream } from "../view/stream";
import { createTicketStore } from "../view/tickets";

export { chooseSelect, handleInput, mayCopy } from "../view/input";
export { createScreencastHub, type HubViewer, type ScreencastHub } from "../view/screencast";
export { DEVTOOLS_EVENTS, DEVTOOLS_COOKIE } from "../view/devtools";
export type { SocketLike } from "../view/socket-types";

export interface BrowserTicketPort {
  issue(): string;
}

export interface BrowserSocketHandler {
  open(ws: SocketLike): void;
  message(ws: SocketLike, data: string | ArrayBuffer | Uint8Array): void;
  close(ws: SocketLike): void;
  drain(ws: SocketLike): void;
}

export interface BrowserSockets {
  /** `{ticket}` for `browser.stream.ticket`. */
  streamTicket(): { ticket: string };
  /** `{ticket, url}` for `browser.devtools.ticket`. */
  devtoolsTicket(tabId: string): { ticket: string; url: string };
  /** Socket paths for P3: `/api/browser/stream`, `/api/browser/devtools`. */
  upgrades(): Record<string, SocketUpgrade>;
  /** The Bun websocket handler for both sockets (told apart by the bound `ws.data`). */
  handler: BrowserSocketHandler;
  /** DevTools frontend assets for core `unauthenticated` under `/api/browser/devtools/*` (cookie-checked). */
  http: UnauthHandler;
  close(): void;
}

export interface BrowserSocketsOptions extends DevtoolsOptions {
  /** Coalescing window of `tabs` messages (default 100 ms). */
  tabsMs?: number;
}

export const BROWSER_SOCKET_PATHS = { stream: BROWSER_STREAM_PATH, devtools: BROWSER_DEVTOOLS_SOCKET_PATH, assets: `${BROWSER_DEVTOOLS_ASSET_PREFIX}*` } as const;

export function createBrowserSockets(service: () => BrowserService, tickets: BrowserTicketPort, opts: BrowserSocketsOptions = {}): BrowserSockets {
  const store = createTicketStore(opts.now);
  const hub = createScreencastHub(service);
  const stream = createStream(service, hub, opts.tabsMs === undefined ? {} : { tabsMs: opts.tabsMs });
  const devtools = createDevtools(service, () => tickets.issue(), store, opts);

  const upgrade =
    (kind: TicketBinding["kind"]): SocketUpgrade =>
    (req, server) => {
      const binding = store.take(new URL(req.url).searchParams.get("t"));
      if (!binding || binding.kind !== kind) return new Response("Invalid or expired socket ticket.", { status: 401 });
      const ok = (server as { upgrade(req: Request, o: { data: TicketBinding }): boolean }).upgrade(req, { data: binding });
      return ok ? undefined : new Response("Upgrade failed.", { status: 400 });
    };

  return {
    streamTicket() {
      const ticket = tickets.issue();
      store.bind(ticket, { kind: "stream" });
      return { ticket };
    },
    devtoolsTicket: (tabId) => devtools.ticket(tabId),
    upgrades: () => ({ [BROWSER_STREAM_PATH]: upgrade("stream"), [BROWSER_DEVTOOLS_SOCKET_PATH]: upgrade("devtools") }),
    handler: {
      open(ws) {
        const d = ws.data as TicketBinding;
        if (d.kind === "stream") stream.open(ws);
        else if (d.kind === "devtools") devtools.open(ws, d.tab);
        else ws.close(1008, "badTicket");
      },
      message(ws, data) {
        const d = ws.data as TicketBinding;
        if (d.kind === "stream") stream.message(ws, data);
        else if (d.kind === "devtools") devtools.message(ws, data);
      },
      close(ws) {
        const d = ws.data as TicketBinding;
        if (d.kind === "stream") stream.close(ws);
        else if (d.kind === "devtools") devtools.close(ws);
      },
      drain(ws) {
        if ((ws.data as TicketBinding).kind === "stream") stream.drain(ws);
      },
    },
    http: (req, url) => devtools.http(req, url),
    close() {
      stream.closeAll();
      hub.close();
    },
  };
}
