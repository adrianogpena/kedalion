// g5: the HTTP and WebSocket listener: core `createServer` + platform `serve`, the socket mux, pages and static files.
// Spec: app.md L148-157 (server rules), L178-195 (control topics), L197-208 (token, Origin, static), L210-212 (confirm);
// lifecycle.md L19 (503 before the window step); redesign.md L81-85 (transport, threat model).
import { join } from "node:path";
import { AppError } from "@kedalion/contract";
import { BROWSER_DEVTOOLS_ASSET_PREFIX } from "@kedalion/contract/browser-protocol";
import {
  AUTH_MSG,
  HAND_OFF_PATH,
  TOKEN_HEADER,
  createServer,
  errorResponse,
  handOffHandler,
  jsonResponse,
  resolvePort,
  type Listener,
  type UnauthHandler,
} from "@kedalion/core";
import type { ServeOptions } from "@kedalion/core/ports";
import { binaryHandlers } from "@kedalion/files/module";
import { mcpMount } from "@kedalion/mcp/module";
import { createPages } from "./pages";
import { createSocketMux, devtoolsAssets, socketUpgrades } from "./sockets";
import { createStatic } from "./static";
import type { App, AppServer } from "./types";

/** `files.upload` accepts up to 256 MB (app.md L152). */
const UPLOAD_ACCEPT = 256 * 1024 * 1024;

const asRecord = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});

export function createAppServer(app: App): AppServer {
  const log = app.log("http");
  const pages = createPages(app);
  const mux = createSocketMux(pages);

  const authed =
    (method: "GET" | "POST", inner: UnauthHandler): UnauthHandler =>
    (req, url) => {
      if (!app.auth.checkToken(req.headers.get(TOKEN_HEADER))) {
        return jsonResponse(new AppError("forbidden", "invalidToken", AUTH_MSG.invalidToken).toJSON(), 401);
      }
      if (req.method !== method) return errorResponse(new AppError("notfound", "routeNotFound", "Route not found."));
      return inner(req, url);
    };

  const upload: UnauthHandler = (req, url) => {
    const declared = Number(req.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > UPLOAD_ACCEPT) {
      return errorResponse(new AppError("invalid", "bodyTooLarge", "Request body too large."));
    }
    return binaryHandlers.uploadHandler(req, url);
  };

  const raw: UnauthHandler = async (_req, url) => {
    const root = url.searchParams.get("root");
    const path = url.searchParams.get("path");
    const limitText = url.searchParams.get("limit");
    const limit = limitText === null ? undefined : Number(limitText);
    if (root === null || path === null || (limit !== undefined && !Number.isFinite(limit))) {
      return errorResponse(new AppError("invalid", "badRequest", "Invalid request."));
    }
    try {
      return await binaryHandlers.rawResponse(root, path, limit);
    } catch (e) {
      if (e instanceof AppError) return errorResponse(e);
      throw e;
    }
  };

  const server = createServer({
    port: () => app.port(),
    state: app.state,
    auth: app.auth,
    routes: app.registry.routes,
    unauthenticated: {
      ...mcpMount,
      [HAND_OFF_PATH]: handOffHandler(
        app.instance.secret,
        (link) => {
          if (!app.host.openLink) {
            log.warn("a second start asked to open a link before the window step");
            return;
          }
          return app.host.openLink(link);
        },
        (m) => log.warn(m),
      ),
      [`${BROWSER_DEVTOOLS_ASSET_PREFIX}*`]: devtoolsAssets,
      "/api/fs/download": binaryHandlers.downloadHandler,
      "/api/fs/view/*": binaryHandlers.viewHandler,
      "/api/fs/upload": authed("POST", upload),
      "/api/fs/raw": authed("GET", raw),
    },
    sockets: socketUpgrades(pages),
    static: createStatic({
      dir: join(app.opts.root, "app", "web", "dist"),
      port: () => app.port(),
      appearance: () => ({ ...asRecord(app.config.get().appearance), syntaxTheme: asRecord(app.config.get().editor).syntaxTheme }),
    }),
    ...(app.flags.dev === undefined ? {} : { dev: app.flags.dev }),
    log: { error: (m) => log.error(m) },
  });

  return {
    async listen(): Promise<Listener> {
      const flagPort = app.flags.port;
      const port = flagPort !== undefined ? flagPort : resolvePort({ env: process.env, config: app.config.get() });
      const options: ServeOptions & { idleTimeout: number } = {
        port,
        idleTimeout: 0,
        fetch: (req, srv) => server.fetch(req, srv),
        websocket: {
          open: mux.open,
          message: mux.message,
          close: mux.close,
          drain: mux.drain,
        },
      };
      let handle;
      try {
        handle = await app.platform.serve(options);
      } catch (e) {
        const code = (e as { code?: unknown }).code;
        if (code === "EADDRINUSE" || (e instanceof Error && /in use|EADDRINUSE/i.test(e.message))) {
          throw Object.assign(e instanceof Error ? e : new Error(String(e)), { code: "EADDRINUSE", port });
        }
        throw e;
      }
      app.setPort(handle.port);
      app.instance.publish(handle.port);
      return { port: handle.port, close: () => void handle.stop() };
    },
    launchUrl(popout) {
      const code = app.auth.issueCode();
      const hash = popout === undefined ? "" : `#/popout/${encodeURIComponent(popout)}`;
      return `${app.origin()}/?c=${code}${hash}`;
    },
  };
}
