// g5: one Bun websocket handler for every socket, routed by `ws.data`; module sockets are looked up per request (modules start after listen).
import { BROWSER_DEVTOOLS_SOCKET_PATH, BROWSER_STREAM_PATH } from "@kedalion/contract/browser-protocol";
import { TERMINAL_SOCKET_PATH } from "@kedalion/contract/terminal-protocol";
import type { SocketUpgrade, UnauthHandler } from "@kedalion/core";
import { browserSockets } from "@kedalion/browser/module";
import { terminalSocket } from "@kedalion/terminal/module";
import { CONTROL_SOCKET_PATH, isControlData, type Pages } from "./pages";

const starting = () => new Response("Starting", { status: 503, headers: { "Retry-After": "1" } });

/** The socket paths of the core server, each delegating at request time. */
export function socketUpgrades(pages: Pages): Record<string, SocketUpgrade> {
  const browser =
    (path: string): SocketUpgrade =>
    (req, server) => {
      const sockets = browserSockets();
      const upgrade = sockets?.upgrades()[path];
      return upgrade ? upgrade(req, server) : starting();
    };
  return {
    [CONTROL_SOCKET_PATH]: pages.upgrade,
    [TERMINAL_SOCKET_PATH]: (req, server) => {
      const socket = terminalSocket();
      return socket ? socket.upgrade(req, server) : starting();
    },
    [BROWSER_STREAM_PATH]: browser(BROWSER_STREAM_PATH),
    [BROWSER_DEVTOOLS_SOCKET_PATH]: browser(BROWSER_DEVTOOLS_SOCKET_PATH),
  };
}

/** The DevTools frontend assets (cookie-checked by the browser module). */
export const devtoolsAssets: UnauthHandler = (req, url) => {
  const sockets = browserSockets();
  return sockets ? sockets.http(req, url) : starting();
};

export interface SocketMux {
  open(ws: any): void;
  message(ws: any, data: string | ArrayBuffer | Uint8Array): void;
  close(ws: any): void;
  drain(ws: any): void;
}

type Kind = "control" | "terminal" | "browser";

function kindOf(data: unknown): Kind {
  if (isControlData(data)) return "control";
  if (data !== null && typeof data === "object" && "session" in data) return "terminal";
  return "browser";
}

export function createSocketMux(pages: Pages): SocketMux {
  const dead = (ws: { close(code?: number, reason?: string): void }) => {
    try {
      ws.close(1011, "notReady");
    } catch {}
  };
  return {
    open(ws) {
      const kind = kindOf(ws.data);
      if (kind === "control") return pages.handler.open(ws);
      const h = kind === "terminal" ? terminalSocket()?.handler : browserSockets()?.handler;
      if (!h) return dead(ws);
      h.open(ws);
    },
    message(ws, data) {
      const kind = kindOf(ws.data);
      if (kind === "control") return pages.handler.message(ws, data);
      const h = kind === "terminal" ? terminalSocket()?.handler : browserSockets()?.handler;
      h?.message(ws, data);
    },
    close(ws) {
      const kind = kindOf(ws.data);
      if (kind === "control") return pages.handler.close(ws);
      const h = kind === "terminal" ? terminalSocket()?.handler : browserSockets()?.handler;
      h?.close(ws);
    },
    drain(ws) {
      if (kindOf(ws.data) === "browser") browserSockets()?.handler.drain(ws);
    },
  };
}
