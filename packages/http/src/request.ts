import { AppError } from "@kedalion/contract";

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export interface HttpRequest {
  method: string;
  url: string;
  headers?: Array<[string, string]>;
  body?: string;
  bodyKind?: "form" | "multipart";
  form?: Array<[string, string]>;
  timeoutMs?: number;
  insecure?: boolean;
  followRedirects?: boolean;
}

export interface ValidRequest {
  method: HttpMethod;
  url: string;
  headers: Array<[string, string]>;
  body?: string;
  bodyKind?: "form" | "multipart";
  form?: Array<[string, string]>;
  timeoutMs: number;
  insecure: boolean;
  followRedirects: boolean;
}

export interface HttpResponseInfo {
  id: string;
  status: number;
  statusText: string;
  url: string;
  redirected: boolean;
  headers: Array<[string, string]>;
  ms: number;
  totalMs: number;
  size: number;
  truncated: boolean;
  contentType: string;
  fileName: string;
  text?: string;
  binary?: true;
}

export const MAX_BODY_CHARS = 900_000;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HEADER_VALUE_BAD = /[\r\n\0]/;
const badRequest = () => new AppError("invalid", "badRequest", "Invalid request.");
const badUrl = () => new AppError("invalid", "badUrl", "Enter a valid http:// or https:// URL.");

function pairs(list: unknown, max: number): Array<[string, string]> {
  if (!Array.isArray(list) || list.length > max) throw badRequest();
  return list.map((p) => {
    if (!Array.isArray(p) || p.length !== 2 || typeof p[0] !== "string" || typeof p[1] !== "string") throw badRequest();
    return [p[0], p[1]];
  });
}

/** The resolved request as a fully defaulted spec; out of range throws, nothing is clamped. */
export function validateRequest(input: HttpRequest): ValidRequest {
  const { method, url, body, bodyKind, timeoutMs = 60_000, insecure = false, followRedirects = true } = input;
  if (typeof method !== "string" || typeof url !== "string") throw badRequest();
  if (!(HTTP_METHODS as readonly string[]).includes(method)) throw new AppError("invalid", "badMethod", "This HTTP method is not supported.");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw badUrl();
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || url.length > 4096) throw badUrl();
  const headers = pairs(input.headers ?? [], 100);
  if (headers.some(([n, v]) => n.length > 200 || !HEADER_NAME.test(n) || v.length > 8192 || HEADER_VALUE_BAD.test(v))) {
    throw new AppError("invalid", "badHeader", "A header name or value is not valid.");
  }
  if (body !== undefined && (typeof body !== "string" || body.length > MAX_BODY_CHARS)) throw badRequest();
  let form: Array<[string, string]> = [];
  if (bodyKind !== undefined) {
    if ((bodyKind !== "form" && bodyKind !== "multipart") || body !== undefined) throw badRequest();
    form = pairs(input.form ?? [], 100);
    if (form.reduce((n, [a, b]) => n + a.length + b.length, 0) > MAX_BODY_CHARS) throw badRequest();
  } else if (input.form !== undefined) throw badRequest();
  if ((body || form.length) && (method === "GET" || method === "HEAD")) {
    throw new AppError("invalid", "bodyNotAllowed", "GET and HEAD requests cannot have a body.");
  }
  if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 300_000) {
    throw new AppError("invalid", "badRequest", "The timeout must be 1000 to 300000 ms.");
  }
  if (typeof insecure !== "boolean" || typeof followRedirects !== "boolean") throw badRequest();
  const out: ValidRequest = { method: method as HttpMethod, url, headers, timeoutMs, insecure, followRedirects };
  if (body) out.body = body;
  if (bodyKind) {
    out.bodyKind = bodyKind;
    out.form = form;
  }
  return out;
}

const EXTENSIONS: Array<[string, string]> = [["json", ".json"], ["html", ".html"], ["xml", ".xml"], ["text/", ".txt"]];

/** Last URL path segment, made safe, with an extension from the content type when it has none. */
export function suggestedName(url: string, contentType: string): string {
  let name = new URL(url).pathname.split("/").pop() ?? "";
  try {
    name = decodeURIComponent(name);
  } catch {
    // keep the raw segment
  }
  name = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "").slice(0, 100).replace(/[. ]+$/, "");
  if (name === "") name = "response";
  if (!/\.[^.]+$/.test(name)) name += EXTENSIONS.find(([part]) => contentType.toLowerCase().includes(part))?.[1] ?? "";
  return name;
}
