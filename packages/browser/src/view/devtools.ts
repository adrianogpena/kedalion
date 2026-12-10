import { randomBytes } from "node:crypto";
import type { CdpClient } from "@kedalion/cdp";
import { AppError } from "@kedalion/contract";
import { BROWSER_DEVTOOLS_ASSET_PREFIX, BROWSER_DEVTOOLS_SOCKET_PATH } from "@kedalion/contract/browser-protocol";
import type { BrowserService } from "../types";
import type { SocketLike } from "./socket-types";
import type { TicketStore } from "./tickets";

export const DEVTOOLS_COOKIE = "kd_devtools";
const COOKIE_TTL_MS = 8 * 60 * 60 * 1000;
const FRONTEND_ENTRY = "devtools/inspector.html";

/** Events the Elements and Sources frontend listens for; the CDP client has no wildcard, so they are subscribed by name. */
export const DEVTOOLS_EVENTS = [
  "DOM.attributeModified",
  "DOM.attributeRemoved",
  "DOM.characterDataModified",
  "DOM.childNodeCountUpdated",
  "DOM.childNodeInserted",
  "DOM.childNodeRemoved",
  "DOM.documentUpdated",
  "DOM.inlineStyleInvalidated",
  "DOM.setChildNodes",
  "DOM.shadowRootPopped",
  "DOM.shadowRootPushed",
  "DOM.pseudoElementAdded",
  "DOM.pseudoElementRemoved",
  "CSS.fontsUpdated",
  "CSS.mediaQueryResultChanged",
  "CSS.styleSheetAdded",
  "CSS.styleSheetChanged",
  "CSS.styleSheetRemoved",
  "Debugger.breakpointResolved",
  "Debugger.paused",
  "Debugger.resumed",
  "Debugger.scriptFailedToParse",
  "Debugger.scriptParsed",
  "Runtime.consoleAPICalled",
  "Runtime.executionContextCreated",
  "Runtime.executionContextDestroyed",
  "Runtime.executionContextsCleared",
  "Runtime.exceptionThrown",
  "Runtime.inspectRequested",
  "Page.frameAttached",
  "Page.frameDetached",
  "Page.frameNavigated",
  "Page.frameStartedLoading",
  "Page.frameStoppedLoading",
  "Page.loadEventFired",
  "Page.domContentEventFired",
  "Page.lifecycleEvent",
  "Page.navigatedWithinDocument",
  "Page.javascriptDialogOpening",
  "Page.javascriptDialogClosed",
  "Log.entryAdded",
  "Network.requestWillBeSent",
  "Network.responseReceived",
  "Network.loadingFinished",
  "Network.loadingFailed",
  "Network.dataReceived",
  "Overlay.inspectNodeRequested",
  "Overlay.nodeHighlightRequested",
  "Overlay.screenshotRequested",
  "Inspector.detached",
  "Inspector.targetCrashed",
  "Target.attachedToTarget",
  "Target.detachedFromTarget",
  "Target.targetInfoChanged",
] as const;

export interface DevtoolsOptions {
  /** Loopback HTTP endpoint of the browser (port mode); undefined in pipe mode. */
  httpBase?: () => string | undefined;
  fetch?: (url: string, init: { redirect: "manual"; signal?: AbortSignal }) => Promise<Response>;
  now?: () => number;
}

export interface Devtools {
  ticket(tabId: string): { ticket: string; url: string };
  http(req: Request, url: URL): Promise<Response>;
  open(ws: SocketLike, tab: string): void;
  message(ws: SocketLike, data: string | ArrayBuffer | Uint8Array): void;
  close(ws: SocketLike): void;
}

interface Relay {
  off: Array<() => void>;
  sessionId?: string;
  client?: CdpClient;
  closed: boolean;
}

const text = (body: string, status: number, headers: Record<string, string> = {}) => new Response(body, { status, headers: { "content-type": "text/plain", ...headers } });

function cookieOf(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

export function createDevtools(service: () => BrowserService, issue: () => string, store: TicketStore, opts: DevtoolsOptions = {}): Devtools {
  const now = opts.now ?? Date.now;
  const doFetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const cookies = new Map<string, number>();
  const relays = new WeakMap<SocketLike, Relay>();

  const cookieValid = (v: string | undefined): boolean => {
    if (!v) return false;
    const exp = cookies.get(v);
    if (exp === undefined) return false;
    if (exp <= now()) {
      cookies.delete(v);
      return false;
    }
    return true;
  };

  return {
    ticket(tabId) {
      if (!service().list().some((t) => t.id === tabId)) throw new AppError("notfound", "unknownTab", "Unknown tab.");
      const ticket = issue();
      const socket = issue();
      store.bind(ticket, { kind: "devtools-page", tab: tabId });
      store.bind(socket, { kind: "devtools", tab: tabId });
      const ws = encodeURIComponent(`${BROWSER_DEVTOOLS_SOCKET_PATH}?t=${socket}`);
      return { ticket, url: `${BROWSER_DEVTOOLS_ASSET_PREFIX}${FRONTEND_ENTRY}?ticket=${ticket}&ws=${ws}` };
    },

    async http(req, url) {
      if (req.method !== "GET" && req.method !== "HEAD") return text("Method not allowed.", 405);
      const rest = url.pathname.startsWith(BROWSER_DEVTOOLS_ASSET_PREFIX) ? url.pathname.slice(BROWSER_DEVTOOLS_ASSET_PREFIX.length) : "";
      const exchange = url.searchParams.get("ticket");
      if (exchange) {
        const b = store.take(exchange);
        if (!b || b.kind !== "devtools-page") return text("Invalid or expired ticket.", 401);
        const value = randomBytes(24).toString("hex");
        cookies.set(value, now() + COOKIE_TTL_MS);
        const next = new URL(url);
        next.searchParams.delete("ticket");
        const ws = next.searchParams.get("ws");
        if (ws?.startsWith("/")) next.searchParams.set("ws", `${req.headers.get("host") ?? url.host}${ws}`);
        return new Response(null, {
          status: 302,
          headers: {
            location: `${next.pathname}${next.search}`,
            "set-cookie": `${DEVTOOLS_COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=${BROWSER_DEVTOOLS_ASSET_PREFIX}`,
          },
        });
      }
      if (!cookieValid(cookieOf(req, DEVTOOLS_COOKIE))) return text("Not authorised.", 401);
      if (!/^devtools\/[A-Za-z0-9_./-]*$/.test(rest) || rest.split("/").includes("..")) return text("Not found.", 404);
      const base = opts.httpBase?.();
      const caps = service().status().capabilities;
      if (!base || caps?.devtoolsFrontend === false) return text("The DevTools frontend is not available over this channel.", 503);
      let upstream: Response;
      try {
        upstream = await doFetch(`${base.replace(/\/$/, "")}/${rest}${url.search}`, { redirect: "manual", signal: req.signal });
      } catch {
        return text("The DevTools frontend could not be loaded.", 502);
      }
      const headers: Record<string, string> = {};
      const type = upstream.headers.get("content-type");
      if (type) headers["content-type"] = type;
      return new Response(upstream.status === 204 || upstream.status === 304 ? null : upstream.body, { status: upstream.status, headers });
    },

    open(ws, tab) {
      const relay: Relay = { off: [], closed: false };
      relays.set(ws, relay);
      void (async () => {
        const svc = service();
        const client = svc.client();
        const rec = svc.list().find((t) => t.id === tab);
        if (!client || !rec) {
          ws.close(1008, "noTab");
          return;
        }
        const r = await client.send("Target.attachToTarget", { targetId: rec.targetId, flatten: true });
        const sessionId: string = r.sessionId;
        if (relay.closed) {
          void client.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
          return;
        }
        relay.client = client;
        relay.sessionId = sessionId;
        for (const name of DEVTOOLS_EVENTS) {
          relay.off.push(
            client.on(name, (params, sid) => {
              if (sid === sessionId) ws.send(JSON.stringify({ method: name, params }));
            }),
          );
        }
        relay.off.push(
          client.on("Target.detachedFromTarget", (p) => {
            if (p?.sessionId === sessionId) ws.close(1001, "detached");
          }),
        );
      })().catch(() => {
        if (!relay.closed) ws.close(1011, "error");
      });
    },

    message(ws, data) {
      const relay = relays.get(ws);
      if (!relay || relay.closed) return;
      let msg: { id?: unknown; method?: unknown; params?: unknown };
      try {
        msg = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
      } catch {
        return;
      }
      if (typeof msg.id !== "number" || typeof msg.method !== "string") return;
      const id = msg.id;
      const params = typeof msg.params === "object" && msg.params !== null ? msg.params : undefined;
      const wait = async (): Promise<void> => {
        for (let i = 0; i < 200 && !relay.sessionId && !relay.closed; i++) await new Promise((r) => setTimeout(r, 10));
      };
      void (async () => {
        await wait();
        if (!relay.client || !relay.sessionId) return;
        try {
          const result = await relay.client.send(msg.method as string, params, relay.sessionId);
          ws.send(JSON.stringify({ id, result: result ?? {} }));
        } catch (e) {
          const code = (e as { code?: unknown }).code;
          ws.send(JSON.stringify({ id, error: { code: typeof code === "number" ? code : -32000, message: e instanceof Error ? e.message : String(e) } }));
        }
      })();
    },

    close(ws) {
      const relay = relays.get(ws);
      if (!relay) return;
      relays.delete(ws);
      relay.closed = true;
      for (const off of relay.off) off();
      if (relay.client && relay.sessionId) void relay.client.send("Target.detachFromTarget", { sessionId: relay.sessionId }).catch(() => undefined);
    },
  };
}
