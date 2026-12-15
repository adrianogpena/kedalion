import type { ErrorKind } from "@kedalion/contract";
import { uiCoreStrings as coreStrings } from "@kedalion/strings";
import { connection, sleep, timing } from "./internal";

/** The part of a contract `RouteDef` the client types need; a real def satisfies it. */
export type RouteShape = {
  id: string;
  input: { _zod: { input: unknown } };
  output: { _zod: { output: unknown } };
  stream?: unknown;
};
export type RouteInput<D extends RouteShape> = D["input"]["_zod"]["input"];
export type RouteOutput<D extends RouteShape> = D["output"]["_zod"]["output"];
export type StreamLine<D extends RouteShape> = D["stream"] extends { _zod: { output: infer L } } ? L : unknown;

export const TOKEN_KEY = "kedalion.token";
let token: string | undefined;

export class RpcError extends Error {
  readonly status: number;
  readonly kind: ErrorKind;
  readonly code: string;
  readonly detail: unknown;
  readonly params: Record<string, unknown>;

  constructor(
    status: number,
    kind: ErrorKind,
    code: string,
    message: string,
    detail: unknown = null,
    params: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "RpcError";
    this.status = status;
    this.kind = kind;
    this.code = code;
    this.detail = detail;
    this.params = params;
  }
}

const KINDS = new Set<string>(["invalid", "forbidden", "notfound", "internal"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The `RpcError` of a failed response; also for byte routes outside RPC. */
export async function toError(res: Response): Promise<RpcError> {
  let body: unknown;
  try {
    body = JSON.parse(await res.text());
  } catch {
    body = undefined;
  }
  if (res.status === 401) connection.set("ended");
  if (isRecord(body) && typeof body.kind === "string" && KINDS.has(body.kind)) {
    return new RpcError(
      res.status,
      body.kind as ErrorKind,
      typeof body.code === "string" ? body.code : "unknown",
      typeof body.message === "string" ? body.message : coreStrings.requestFailed,
      body.detail ?? null,
      isRecord(body.params) ? body.params : {},
    );
  }
  return new RpcError(res.status, "internal", `http${res.status}`, coreStrings.requestFailed);
}

async function post(path: string, body: unknown, authed: boolean, signal?: AbortSignal): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authed) {
    const t = token ?? sessionStorage.getItem(TOKEN_KEY) ?? undefined;
    if (t) headers["x-kedalion-token"] = t;
  }
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(path, { method: "POST", headers, body: JSON.stringify(body ?? {}), signal });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new RpcError(0, "internal", "network", coreStrings.networkError);
    }
    if (res.status === 503 && attempt < timing.startingRetries) {
      await sleep(timing.startingRetryMs);
      continue;
    }
    if (!res.ok) throw await toError(res);
    return res;
  }
}

/** Trades the `?c=` launch code for the session token, keeps it in sessionStorage and strips `c` from the URL. */
export async function startSession(): Promise<void> {
  const url = new URL(location.href);
  const code = url.searchParams.get("c");
  if (code === null) {
    token = sessionStorage.getItem(TOKEN_KEY) ?? undefined;
    return;
  }
  url.searchParams.delete("c");
  history.replaceState(null, "", url.pathname + url.search + url.hash);
  const res = await post("/api/session", { code }, false);
  const out = (await res.json()) as { token: string };
  token = out.token;
  sessionStorage.setItem(TOKEN_KEY, token);
}

export async function rpc<D extends RouteShape = RouteShape>(id: D["id"], input?: RouteInput<D>): Promise<RouteOutput<D>> {
  const res = await post(`/api/${id}`, input, true);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as RouteOutput<D>;
}

/**
 * Calls a stream route and passes each NDJSON line to `onLine`. Resolves at `{"$end":true}`
 * (or when `signal` aborts); rejects with RpcError for `{"$error":...}` and for a stream that stops early.
 */
export async function rpcStream<D extends RouteShape = RouteShape>(
  id: D["id"],
  input: RouteInput<D>,
  onLine: (line: StreamLine<D>) => void,
  signal?: AbortSignal,
): Promise<void> {
  let res: Response;
  try {
    res = await post(`/api/${id}`, input, true, signal);
  } catch (e) {
    if (signal?.aborted) return;
    throw e;
  }
  if (!res.body) throw new RpcError(res.status, "internal", "streamDropped", coreStrings.streamDropped);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  const handle = (raw: string): boolean => {
    const line = raw.trim();
    if (!line) return false;
    const value: unknown = JSON.parse(line);
    if (isRecord(value) && value.$end === true) return true;
    if (isRecord(value) && isRecord(value.$error)) {
      const e = value.$error;
      throw new RpcError(
        res.status,
        KINDS.has(String(e.kind)) ? (e.kind as ErrorKind) : "internal",
        typeof e.code === "string" ? e.code : "unknown",
        typeof e.message === "string" ? e.message : coreStrings.requestFailed,
      );
    }
    onLine(value as StreamLine<D>);
    return false;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const raw = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (handle(raw)) {
          void reader.cancel().catch(() => {});
          return;
        }
      }
    }
    buf += decoder.decode();
    if (buf.trim() && handle(buf)) return;
  } catch (e) {
    if (signal?.aborted) return;
    throw e;
  }
  if (signal?.aborted) return;
  throw new RpcError(res.status, "internal", "streamDropped", coreStrings.streamDropped);
}
