import { AppError } from "@kedalion/contract";
import type { SourceCtx } from "../types";

export type SourceErrorCode = "not-configured" | "auth" | "rate-limited" | "offline" | "upstream" | "tool-missing";

const KIND = {
  "not-configured": "invalid",
  auth: "forbidden",
  "rate-limited": "internal",
  offline: "internal",
  upstream: "internal",
  "tool-missing": "invalid",
} as const;

export function sourceError(code: SourceErrorCode, message: string, detail?: string, params?: Record<string, unknown>): AppError {
  return new AppError(KIND[code], `source-${code}`, message, detail, params);
}

export const toolMissing = (tool: string): AppError => sourceError("tool-missing", `A required tool is not installed: ${tool}.`, tool);

export const dashboardInvalid = (message: string): AppError => new AppError("invalid", "dashboardInvalid", message);
export const dashboardNotFound = (message: string): AppError => new AppError("notfound", "dashboardNotFound", message);
export const dashboardFileError = (message: string): AppError => new AppError("internal", "dashboardFileError", message);

/** 401/403 `auth`, 429 or an exhausted quota `rate-limited`, else `upstream`. */
export function codeForStatus(status: number, headers: Pick<Headers, "get">): SourceErrorCode {
  if (status === 429 || headers.get("x-ratelimit-remaining") === "0") return "rate-limited";
  if (status === 401 || status === 403) return "auth";
  return "upstream";
}

/** Milliseconds to wait from `retry-after` (seconds or date) or `x-ratelimit-reset` (epoch seconds); undefined when absent. */
export function retryAfterMs(headers: Pick<Headers, "get">, now: number): number | undefined {
  const ra = headers.get("retry-after")?.trim();
  if (ra) {
    if (/^\d+(\.\d+)?$/.test(ra)) return Math.round(Number(ra) * 1000);
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const reset = headers.get("x-ratelimit-reset")?.trim();
  if (reset && /^\d+$/.test(reset)) return Math.max(0, Number(reset) * 1000 - now);
  return undefined;
}

const isAbort = (err: unknown): boolean => (err as { name?: string } | null)?.name === "AbortError";

/** `ctx.fetch` for a source: network failure -> offline, non-2xx -> auth, rate-limited or upstream; a 304 is returned; aborts pass through. */
export async function sourceFetch(ctx: Pick<SourceCtx, "fetch" | "signal" | "now">, url: string, init: RequestInit = {}): Promise<Response> {
  const signal = init.signal ?? ctx.signal;
  let res: Response;
  try {
    res = await ctx.fetch(url, { ...init, signal });
  } catch (err) {
    if (signal?.aborted || isAbort(err)) throw err;
    throw sourceError("offline", "The service is not reachable.", String((err as Error)?.message ?? err));
  }
  if (res.ok || res.status === 304) return res;
  const code = codeForStatus(res.status, res.headers);
  const wait = code === "rate-limited" ? retryAfterMs(res.headers, ctx.now()) : undefined;
  throw sourceError(
    code,
    `The service answered ${res.status}.`,
    `${res.status} ${res.statusText}`.trim(),
    wait === undefined ? undefined : { retryAfterMs: wait },
  );
}

/** The body as UTF-8 text, read in chunks and stopped at `maxBytes`. A declared content-length over the cap is refused up front. */
export async function readLimited(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (Number(res.headers.get("content-length") ?? 0) > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return { text: "", truncated: true };
  }
  const reader = res.body?.getReader();
  if (!reader) return { text: "", truncated: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - size));
      size = maxBytes;
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return { text: new TextDecoder().decode(all), truncated };
}
