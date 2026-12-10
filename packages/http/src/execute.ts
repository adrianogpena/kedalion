import { AppError } from "@kedalion/contract";
import type { DataEnvironment, DataStore } from "@kedalion/contract/data-store";
import { insecureFetch } from "@kedalion/platform/fetch";
import { bodyStore } from "./body-store";
import { appendHttpLog, isWrite, maskUrl } from "./log";
import { suggestedName, validateRequest, type HttpRequest, type HttpResponseInfo, type ValidRequest } from "./request";
import { createResolver, type Resolver } from "./resolve";
import { checkSecretHost, isOwnOrigin, ownOriginRefused, redactEcho } from "./secrets";

/** What `send` needs of the core context (`CoreContext` fits). */
export interface HttpCtx {
  origin(): string;
  stores: { data?: DataStore };
}

export interface SendOptions {
  ctx: HttpCtx;
  /** Environment id, else name (case-insensitive). */
  environment?: string;
  vars?: Record<string, string>;
  signal?: AbortSignal;
  client: "ui" | "mcp";
  /** Launch id or `anonymous` for `mcp`; ignored for `ui` (logged empty). */
  caller?: string;
  /** false: the response is not put in the body store. */
  keepBody?: boolean;
  /** The body read stops here (at most the per-client cap); 0 cancels the body. */
  maxBytes?: number;
  /** false: no `http_log` row. */
  log?: boolean;
}

const MAX_REDIRECTS = 10;
const CAPS = { mcp: 5 * 1024 * 1024, ui: 10 * 1024 * 1024 };
const CROSS_ORIGIN_DROP = ["authorization", "cookie", "proxy-authorization"];
const badRequest = () => new AppError("invalid", "badRequest", "Invalid request.");

const isTextType = (contentType: string) => {
  const type = contentType.split(";")[0]!.trim().toLowerCase();
  return type === "" || type.startsWith("text/") || /json|xml|javascript/.test(type) || type === "application/x-www-form-urlencoded";
};

function validVars(raw: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const entries = Object.entries(raw ?? {});
  if (entries.length > 100) throw badRequest();
  for (const [name, value] of entries) {
    if (typeof value !== "string" || value.length > 65_536) throw badRequest();
    out[name] = value;
  }
  return out;
}

function findEnvironment(data: DataStore | undefined, key: string): DataEnvironment {
  if (!data) throw new AppError("internal", "notReady", "The data store is not ready");
  const env = data.environments.get(key) ?? data.environments.getByName(key);
  if (!env) {
    const saved = data.environments.list().map((e) => e.name).join(", ") || "none";
    throw new AppError("invalid", "unknownEnvironment", `Unknown environment "${key}". Saved: ${saved}`);
  }
  return env;
}

async function readCapped(res: Response, cap: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(0), truncated: false };
  if (cap <= 0) {
    await reader.cancel().catch(() => {});
    return { bytes: new Uint8Array(0), truncated: false };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = cap - total;
    if (value.length > room) {
      chunks.push(value.subarray(0, room));
      total += room;
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.length;
  }
  return { bytes, truncated };
}

/** Resolves `{{name}}` in url, header values, body and form values; returns the request and the header names that carried secrets. */
async function resolveRequest(request: HttpRequest, r: Resolver, used: Set<string>) {
  const rs = async (text: string) => {
    for (const n of r.secretNames(text)) used.add(n);
    return r.resolve(text);
  };
  const secretHeaders = new Set<string>();
  const mapPairs = async (list: unknown, headers: boolean) => {
    if (!Array.isArray(list)) return list as never;
    const out: unknown[] = [];
    for (const p of list) {
      if (!Array.isArray(p) || p.length !== 2 || typeof p[0] !== "string" || typeof p[1] !== "string") {
        out.push(p);
        continue;
      }
      if (headers && r.secretNames(p[1]).length > 0) secretHeaders.add(p[0].toLowerCase());
      out.push([p[0], await rs(p[1])]);
    }
    return out as Array<[string, string]>;
  };
  const out: HttpRequest = { ...request };
  if (typeof out.url === "string") out.url = await rs(out.url);
  if (out.headers !== undefined) out.headers = await mapPairs(out.headers, true);
  if (out.form !== undefined) out.form = await mapPairs(out.form, false);
  if (typeof out.body === "string") out.body = await rs(out.body);
  return { request: out, secretHeaders };
}

function buildBody(req: ValidRequest): { body: string | URLSearchParams | FormData | undefined; headers: Array<[string, string]>; size: number } {
  let headers = req.headers;
  if (req.bodyKind && req.form?.length) {
    if (req.bodyKind === "multipart") {
      const data = new FormData();
      for (const [n, v] of req.form) data.append(n, v);
      headers = headers.filter(([n]) => n.toLowerCase() !== "content-type");
      return { body: data, headers, size: req.form.reduce((s, [a, b]) => s + a.length + b.length, 0) };
    }
    const params = new URLSearchParams(req.form);
    if (!headers.some(([n]) => n.toLowerCase() === "content-type")) headers = [...headers, ["Content-Type", "application/x-www-form-urlencoded"]];
    return { body: params, headers, size: params.toString().length };
  }
  return { body: req.body, headers, size: req.body ? new TextEncoder().encode(req.body).length : 0 };
}

/** Sends one request from the server: resolves variables, enforces host-bound secrets and the own-origin refusal, follows redirects by hand. */
export async function send(request: HttpRequest, opts: SendOptions): Promise<HttpResponseInfo> {
  const { ctx, client } = opts;
  const data = ctx.stores.data;
  const started = performance.now();
  const at = Date.now();
  let env: DataEnvironment | undefined;
  let logUrl = typeof request.url === "string" ? request.url : "";
  let method = typeof request.method === "string" ? request.method : "";
  let secretValues = new Map<string, string>();
  let reqSize = 0;
  let info: HttpResponseInfo | undefined;
  let error: string | null = null;
  try {
    if (opts.environment) env = findEnvironment(data, opts.environment);
    const environment = env;
    const resolver = createResolver({
      vars: validVars(opts.vars),
      env: environment,
      secret: environment && data ? (name) => data.environments.resolveSecret(environment.id, name) : undefined,
    });
    const used = new Set<string>();
    const { request: resolved, secretHeaders } = await resolveRequest(request, resolver, used);
    secretValues = resolver.secretValues();
    resolver.check();
    const req = validateRequest(resolved);
    method = req.method;
    logUrl = req.url;
    const secrets = [...used];
    const hosts = env?.hosts ?? [];
    const first = new URL(req.url);
    if (isOwnOrigin(first, ctx.origin())) throw ownOriginRefused();
    checkSecretHost(hosts, secrets, first);

    const built = buildBody(req);
    reqSize = built.size;
    let headers = built.headers;
    let body = built.body;
    let cur = first;
    let m: string = req.method;
    const timeout = AbortSignal.timeout(req.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    try {
      let hops = 0;
      let res: Response;
      for (;;) {
        res = await insecureFetch(cur, { method: m, headers, body, redirect: "manual", signal }, req.insecure);
        const location = res.headers.get("location");
        if (!req.followRedirects || res.status < 300 || res.status >= 400 || res.status === 304 || !location) break;
        if (hops >= MAX_REDIRECTS) throw new AppError("internal", "httpFailed", "Too many redirects.");
        hops++;
        await res.body?.cancel().catch(() => {});
        const next = new URL(location, cur);
        if (next.protocol !== "http:" && next.protocol !== "https:") throw new AppError("internal", "httpFailed", "A redirect went to an unsupported URL.");
        if (isOwnOrigin(next, ctx.origin())) throw ownOriginRefused();
        checkSecretHost(hosts, secrets, next);
        if (res.status === 303 ? m !== "HEAD" : (res.status === 301 || res.status === 302) && m === "POST") {
          m = "GET";
          body = undefined;
          headers = headers.filter(([n]) => !["content-type", "content-length"].includes(n.toLowerCase()));
        }
        if (next.origin !== cur.origin) {
          headers = headers.filter(([n]) => !CROSS_ORIGIN_DROP.includes(n.toLowerCase()) && !secretHeaders.has(n.toLowerCase()));
        }
        cur = next;
      }
      const ms = Math.round(performance.now() - started);
      const cap = Math.min(opts.maxBytes ?? Infinity, CAPS[client]);
      const read = await readCapped(res, cap);
      const totalMs = Math.round(performance.now() - started);
      const contentType = res.headers.get("content-type") ?? "";
      let bytes = read.bytes;
      let text: string | undefined;
      if (isTextType(contentType) && !bytes.subarray(0, 8000).includes(0)) text = new TextDecoder().decode(bytes);
      let outHeaders: Array<[string, string]> = [...res.headers];
      if (secretValues.size > 0) {
        outHeaders = outHeaders.map(([n, v]) => [n, redactEcho(v, secretValues)]);
        if (text !== undefined) {
          const redacted = redactEcho(text, secretValues);
          if (redacted !== text) {
            text = redacted;
            bytes = new TextEncoder().encode(redacted);
          }
        }
      }
      const id = crypto.randomUUID();
      info = {
        id,
        status: res.status,
        statusText: res.statusText,
        url: cur.href,
        redirected: hops > 0,
        headers: outHeaders,
        ms,
        totalMs,
        size: read.bytes.length,
        truncated: read.truncated,
        contentType,
        fileName: suggestedName(cur.href, contentType),
      };
      if (text !== undefined) info.text = text;
      else info.binary = true;
      if (opts.keepBody !== false) bodyStore.put(id, { bytes, contentType, url: cur.href });
      return info;
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      if (timeout.aborted) throw new AppError("internal", "httpTimeout", "The request timed out.");
      if (err instanceof AppError) throw err;
      throw new AppError("internal", "httpFailed", "The request failed.", err instanceof Error ? err.message : String(err));
    }
  } catch (err) {
    error = err instanceof AppError ? err.code : opts.signal?.aborted ? "aborted" : "error";
    throw err;
  } finally {
    if (opts.log !== false) {
      appendHttpLog(data, {
        source: client,
        caller: client === "ui" ? "" : (opts.caller ?? "anonymous"),
        write: isWrite(method),
        environment: env?.name ?? "",
        method,
        url: maskUrl(logUrl, secretValues),
        status: info?.status ?? 0,
        ms: info?.totalMs ?? Math.round(performance.now() - started),
        reqSize,
        resSize: info?.size ?? 0,
        error,
        at,
      });
    }
  }
}
