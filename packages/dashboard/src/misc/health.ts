import { select } from "@kedalion/contract/json-path";
import type { HttpRequest, HttpResponseInfo, SendOptions } from "@kedalion/http";
import { codeForStatus, dashboardInvalid, sourceError } from "../ext/g3";
import type { SourceCtx } from "../types";
import { parseHeaderLines } from "./lines";

export type SendFn = (request: HttpRequest, opts: SendOptions) => Promise<HttpResponseInfo>;

export interface HealthResult {
  label: string;
  /** The configured URL, `{{...}}` unresolved. */
  url: string;
  /** HTTP status; 0 when the request failed or timed out. */
  status: number;
  latencyMs: number;
  ok: boolean;
  error?: "invalid" | "timeout" | "network";
}

export interface HttpTarget {
  environment: string;
  headers: string;
  insecure: boolean;
}

const MAX_JSON_BYTES = 1_000_000;
const errCode = (err: unknown): string | undefined => (err as { code?: unknown } | null)?.code as string | undefined;
const isAppError = (err: unknown): boolean => typeof (err as { kind?: unknown } | null)?.kind === "string" && typeof errCode(err) === "string";

const sendOptions = (ctx: SourceCtx, target: HttpTarget, maxBytes: number): SendOptions => ({
  ctx: ctx.mctx.ctx,
  client: "ui",
  ...(target.environment ? { environment: target.environment } : {}),
  signal: ctx.signal,
  keepBody: false,
  log: false,
  maxBytes,
});

/** The display tone of a check: `crit` when down, `warn` from 2000 ms, else `ok`. */
export const healthTone = (r: Pick<HealthResult, "ok" | "latencyMs">): "ok" | "warn" | "crit" => (!r.ok ? "crit" : r.latencyMs >= 2000 ? "warn" : "ok");

/** GET `url` once (no redirects, body cancelled); ok is 200-399. Network errors become a result; the panel's errors throw. */
export async function checkUrl(send: SendFn, ctx: SourceCtx, target: HttpTarget, label: string, url: string, timeoutMs: number): Promise<HealthResult> {
  const started = performance.now();
  const request: HttpRequest = { method: "GET", url, headers: parseHeaderLines(target.headers), timeoutMs, insecure: target.insecure, followRedirects: false };
  try {
    const info = await send(request, sendOptions(ctx, target, 0));
    return { label, url, status: info.status, latencyMs: Math.round(info.ms), ok: info.status >= 200 && info.status < 400 };
  } catch (err) {
    if (ctx.signal.aborted) throw err;
    const code = isAppError(err) ? errCode(err) : "httpFailed";
    const error = code === "badUrl" ? "invalid" : code === "httpTimeout" ? "timeout" : code === "httpFailed" ? "network" : undefined;
    if (!error) throw err;
    return { label, url, status: 0, latencyMs: Math.round(performance.now() - started), ok: false, error };
  }
}

export interface JsonMetricData {
  /** Undefined when the path is missing or not a number. */
  value: number | undefined;
  /** The raw value, shown when it is not numeric. */
  raw?: string;
}

/** The value as a finite number (numbers and numeric strings), else undefined. */
export function asNumber(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** GET a JSON document through the http module; http(s) only, 10 s, 1,000,000 bytes. */
export async function fetchJson(send: SendFn, ctx: SourceCtx, target: HttpTarget, url: string): Promise<unknown> {
  const headers: [string, string][] = [["accept", "application/json"], ...parseHeaderLines(target.headers)];
  let info: HttpResponseInfo;
  try {
    info = await send({ method: "GET", url, headers, timeoutMs: 10_000, insecure: target.insecure, followRedirects: true }, sendOptions(ctx, target, MAX_JSON_BYTES));
  } catch (err) {
    if (ctx.signal.aborted) throw err;
    const code = isAppError(err) ? errCode(err) : "httpFailed";
    if (code === "badUrl") throw dashboardInvalid("Only http(s) URLs are allowed");
    if (code === "httpTimeout" || code === "httpFailed") throw sourceError("offline", "Could not fetch the URL", (err as Error).message);
    throw err;
  }
  if (info.status < 200 || info.status >= 300) {
    throw sourceError(codeForStatus(info.status, new Headers(info.headers)), `The URL answered ${info.status}`, String(info.status));
  }
  if (info.truncated) throw dashboardInvalid("The response is too large");
  try {
    return JSON.parse(info.text ?? "");
  } catch {
    throw dashboardInvalid("The response is not JSON");
  }
}

/** The value found at `path` in `doc` (the document itself for an empty path); a bad path finds nothing. */
export function lookup(doc: unknown, path: string): unknown {
  if (path.trim() === "") return doc;
  try {
    return select(doc, path.trim());
  } catch {
    return undefined;
  }
}

/** The metric of `found`: a number, else the raw text (<= 200 chars) when found. */
export function metricOf(found: unknown): JsonMetricData {
  const value = asNumber(found);
  const raw = value === undefined && found !== undefined ? (typeof found === "object" ? JSON.stringify(found) : String(found)).slice(0, 200) : undefined;
  return { value, ...(raw !== undefined && { raw }) };
}
