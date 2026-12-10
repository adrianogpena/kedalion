import { AppError, DEFAULT_BODY_CAP, type RouteDef } from "@kedalion/contract";
import {
  AUTH_MSG,
  TOKEN_HEADER,
  createAuth,
  hostAllowed,
  matchKey,
  originAllowed,
  type Auth,
} from "./auth";

export interface RouteContext {
  signal: AbortSignal;
  req: Request;
}

/** A stream route's handler returns an async iterable: one value per line. */
export interface RouteImpl {
  def: RouteDef;
  handler(input: any, ctx: RouteContext): unknown;
}

export type UnauthHandler = (req: Request, url: URL) => Response | Promise<Response>;
export type SocketUpgrade = (req: Request, server: unknown) => Response | undefined;

export interface ServerDeps {
  /** The listening port, read per request (the origin check needs it). */
  port(): number;
  /** Before `ready`, everything but the instance hand-off answers 503. */
  state?: { ready: boolean };
  auth?: Auth;
  routes?: RouteImpl[];
  /** Keys ending `/*` match a prefix (also outside `/api/`, e.g. `/mcp/*`: no origin check there); each handler checks its own credential. */
  unauthenticated?: Record<string, UnauthHandler>;
  /** Ticketed WebSocket paths (the terminal and screencast sockets). */
  sockets?: Record<string, SocketUpgrade>;
  static?: (req: Request, url: URL) => Response | Promise<Response>;
  dev?: boolean;
  devOrigins?: string[];
  log?: { error(message: string): void };
}

export interface Server {
  auth: Auth;
  fetch(req: Request, server?: unknown): Promise<Response | undefined>;
}

export const HAND_OFF_PATH = "/api/instance/open";
export const SESSION_PATH = "/api/session";

const JSON_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } as const;

export function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value === undefined ? null : value), {
    status,
    headers: { ...JSON_HEADERS, "Content-Type": "application/json; charset=utf-8" },
  });
}

export function errorResponse(e: AppError): Response {
  return jsonResponse(e.toJSON(), e.status);
}

/** Reads a JSON object body, counting bytes while streaming (chunked bodies too). Empty = `{}`. */
export async function readJsonBody(req: Request, cap: number = DEFAULT_BODY_CAP): Promise<Record<string, unknown>> {
  const tooLarge = () => new AppError("invalid", "bodyTooLarge", "Request body too large.");
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
  }
  if (total === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError("invalid", "invalidJson", "Invalid JSON.");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AppError("invalid", "invalidJson", "Invalid JSON.");
  }
  return parsed as Record<string, unknown>;
}

const isAsyncIterable = (v: unknown): v is AsyncIterable<unknown> =>
  v !== null && typeof v === "object" && Symbol.asyncIterator in v;

export function createServer(deps: ServerDeps): Server {
  const auth = deps.auth ?? createAuth({ dev: deps.dev });
  const routes = new Map<string, RouteImpl>();
  const unauth = deps.unauthenticated ?? {};
  const sockets = deps.sockets ?? {};
  const seen = new Set<string>([SESSION_PATH]);

  const claim = (kind: string, path: string) => {
    if (seen.has(path)) throw new Error(`Duplicate ${kind}: ${path}`);
    seen.add(path);
  };
  for (const impl of deps.routes ?? []) {
    claim("route key", impl.def.path);
    routes.set(impl.def.path, impl);
  }
  for (const key of Object.keys(unauth)) claim("route key", key);
  for (const key of Object.keys(sockets)) claim("socket path", key);

  const log = deps.log ?? { error: () => {} };

  const toAppError = (e: unknown): AppError => {
    if (e instanceof AppError) return e;
    log.error(`unhandled error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    return new AppError("internal", "raw", "Internal error.");
  };

  async function callRoute(impl: RouteImpl, req: Request): Promise<Response> {
    const body = await readJsonBody(req, impl.def.bodyCap);
    const parsed = impl.def.input.safeParse(body);
    if (!parsed.success) {
      throw new AppError("invalid", "badRequest", "Invalid request.", parsed.error.issues);
    }
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    req.signal.addEventListener("abort", onAbort);
    const ctx: RouteContext = { signal: abort.signal, req };
    const finish = () => req.signal.removeEventListener("abort", onAbort);
    let result: unknown;
    try {
      result = await impl.handler(parsed.data, ctx);
    } catch (e) {
      finish();
      throw e;
    }
    if (impl.def.stream === undefined) {
      finish();
      return jsonResponse(result);
    }
    if (!isAsyncIterable(result)) {
      finish();
      throw new Error(`Stream route ${impl.def.id} did not return an async iterable`);
    }
    return streamResponse(result, abort, finish);
  }

  async function streamResponse(
    source: AsyncIterable<unknown>,
    abort: AbortController,
    finish: () => void,
  ): Promise<Response> {
    const it = source[Symbol.asyncIterator]();
    let first: IteratorResult<unknown>;
    try {
      first = await it.next();
    } catch (e) {
      finish();
      throw e;
    }
    const enc = new TextEncoder();
    const line = (v: unknown) => enc.encode(`${JSON.stringify(v)}\n`);
    let pending: IteratorResult<unknown> | undefined = first;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const r = pending ?? (await it.next());
          pending = undefined;
          if (r.done) {
            controller.enqueue(line({ $end: true }));
            controller.close();
            finish();
            return;
          }
          controller.enqueue(line(r.value));
        } catch (e) {
          const err = toAppError(e);
          controller.enqueue(line({ $error: { kind: err.kind, code: err.code, message: err.message } }));
          controller.close();
          finish();
        }
      },
      async cancel() {
        abort.abort();
        finish();
        try {
          await it.return?.();
        } catch {}
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { ...JSON_HEADERS, "Content-Type": "application/x-ndjson" },
    });
  }

  async function handleApi(req: Request, url: URL, server: unknown): Promise<Response | undefined> {
    const path = url.pathname;
    const allowNull = req.method === "GET" && path.startsWith("/api/fs/view/");
    if (!originAllowed(req.headers.get("origin"), { port: deps.port(), dev: deps.dev, devOrigins: deps.devOrigins, allowNull })) {
      return errorResponse(new AppError("forbidden", "badOrigin", AUTH_MSG.badOrigin));
    }

    if (path === SESSION_PATH) {
      if (req.method !== "POST") return errorResponse(new AppError("notfound", "routeNotFound", "Route not found."));
      const body = await readJsonBody(req);
      const code = typeof body.code === "string" ? body.code : "";
      const token = auth.exchangeCode(code);
      if (token === undefined) return jsonResponse(new AppError("forbidden", "invalidCode", AUTH_MSG.invalidCode).toJSON(), 401);
      return jsonResponse({ token });
    }

    const key = matchKey(Object.keys(unauth), path);
    if (key !== undefined) return await unauth[key]!(req, url);

    const upgrade = sockets[path];
    if (upgrade) {
      if (req.method !== "GET") {
        return jsonResponse(new AppError("invalid", "methodNotAllowed", "Method not allowed.").toJSON(), 405);
      }
      const ticket = url.searchParams.get("t");
      if (!auth.peekTicket(ticket)) {
        return jsonResponse(new AppError("forbidden", "invalidTicket", AUTH_MSG.invalidTicket).toJSON(), 401);
      }
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return errorResponse(new AppError("invalid", "upgradeRequired", "Upgrade required."));
      }
      auth.consumeTicket(ticket);
      return upgrade(req, server);
    }

    const impl = routes.get(path);
    if (impl?.def.unauthenticated === undefined && !auth.checkToken(req.headers.get(TOKEN_HEADER))) {
      return jsonResponse(new AppError("forbidden", "invalidToken", AUTH_MSG.invalidToken).toJSON(), 401);
    }
    if (!impl || req.method !== "POST") {
      return errorResponse(new AppError("notfound", "routeNotFound", "Route not found."));
    }
    return await callRoute(impl, req);
  }

  return {
    auth,
    async fetch(req, server) {
      try {
        const url = new URL(req.url);
        if (!hostAllowed(req.headers.get("host") ?? url.host)) {
          return new Response("Forbidden host", { status: 403, headers: { "X-Content-Type-Options": "nosniff" } });
        }
        const isApi = url.pathname.startsWith("/api/");
        if (deps.state && !deps.state.ready && url.pathname !== HAND_OFF_PATH) {
          return new Response("Starting", { status: 503, headers: { "Retry-After": "1" } });
        }
        if (isApi) return await handleApi(req, url, server);
        if (!isApi) {
          const key = matchKey(Object.keys(unauth), url.pathname);
          if (key !== undefined) return await unauth[key]!(req, url);
        }
        if (deps.static) return await deps.static(req, url);
        return new Response("Not found", { status: 404 });
      } catch (e) {
        return errorResponse(toAppError(e));
      }
    },
  };
}
