// g15: view stream socket, input, screencast hub, DevTools relay (+ the node-free protocol types in packages/contract/src/browser-protocol.ts, new file of g15).
// Spec: browser.md L299-304 (§ Screencast), L305-315 (§ Embedded view), L316-325 (§ DevTools panel), L389-402 (§ UI RPC and sockets: stream socket messages),
// L326-335 (§ Browser view UI and keys: server-side input only). Real: core http.ts:24 `SocketUpgrade`, :36 `sockets`; ticket pattern of
// packages/terminal/src/socket.ts (TicketPort :13, bind :40, createTerminalSocket :73); cdp `startScreencast` screencast.ts:23, `createFrameSink` frame-sink.ts:23,
// `mapInput(ev: UiInputEvent): CdpCall[]` input.ts:78. P3 mounts the socket paths and wires the ticket issuer.
// OLD: kedalion/packages/view-browser/src/server/socket.ts, routes.ts (stream/devtools parts), service.ts input/screencast parts, ../protocol.ts.
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g43-browser-module.md.
import type { SocketUpgrade } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { BrowserService } from "../types";

export interface BrowserTicketPort {
  issue(): string;
}
export interface BrowserSockets {
  /** `{ticket}` for `browser.stream.ticket`. */
  streamTicket(): { ticket: string };
  /** `{ticket, url}` for `browser.devtools.ticket`. */
  devtoolsTicket(tabId: string): { ticket: string; url: string };
  /** Socket paths for P3: `/api/browser/stream`, `/api/browser/devtools`. */
  upgrades(): Record<string, SocketUpgrade>;
  close(): void;
}
export function createBrowserSockets(_service: () => BrowserService, _tickets: BrowserTicketPort): BrowserSockets {
  return notImplemented("g15");
}
