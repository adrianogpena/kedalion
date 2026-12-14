/** The request a curl command describes, and the wire request made from it. */

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];
export type HttpBodyLang = 'json' | 'xml' | 'text' | 'form' | 'multipart';
export type HttpAuthKind = 'basic' | 'bearer';

export interface HttpHeaderDraft {
  name: string;
  value: string;
  enabled: boolean;
}

export interface HttpFormField {
  name: string;
  value: string;
}

export interface HttpRequestDraft {
  method: HttpMethod;
  url: string;
  headers: HttpHeaderDraft[];
  body: string;
  bodyLang: HttpBodyLang;
  form?: HttpFormField[];
  authKind?: HttpAuthKind;
  timeoutMs?: number;
  insecure?: boolean;
  followRedirects?: boolean;
}

/** The request `data.http.send` takes. */
export interface HttpRequestSpec {
  method: HttpMethod;
  url: string;
  headers: Array<[string, string]>;
  body?: string;
  bodyKind?: 'form' | 'multipart';
  form?: Array<[string, string]>;
  timeoutMs?: number;
  insecure?: boolean;
  followRedirects?: boolean;
}

export const emptyDraft = (): HttpRequestDraft => ({ method: 'GET', url: '', headers: [], body: '', bodyLang: 'json' });

/** GET and HEAD requests carry no body. */
export const sendsBody = (method: HttpMethod): boolean => method !== 'GET' && method !== 'HEAD';

/** A timeout in seconds as whole-second milliseconds within 1 s to 300 s; undefined for empty or not a number. */
export function timeoutFromSeconds(text: string): number | undefined {
  const n = Number(text);
  if (text.trim() === '' || !Number.isFinite(n)) return undefined;
  return Math.min(300_000, Math.max(1000, Math.round(n) * 1000));
}

/** `auth` is the Authorization value; an enabled Authorization header wins over it. */
export function draftToSpec(draft: HttpRequestDraft, auth?: string): HttpRequestSpec {
  const headers: Array<[string, string]> = draft.headers
    .filter((h) => h.enabled && h.name.trim() !== '')
    .map((h) => [h.name.trim(), h.value]);
  const has = (name: string) => headers.some(([n]) => n.toLowerCase() === name);
  if (auth && !has('authorization')) headers.push(['Authorization', auth]);
  const spec: HttpRequestSpec = { method: draft.method, url: draft.url, headers };
  if (draft.bodyLang === 'form' || draft.bodyLang === 'multipart') {
    const form = (draft.form ?? []).filter((f) => f.name.trim() !== '').map((f): [string, string] => [f.name.trim(), f.value]);
    if (sendsBody(draft.method) && form.length) {
      spec.bodyKind = draft.bodyLang;
      spec.form = form;
    }
  } else if (sendsBody(draft.method) && draft.body !== '') {
    spec.body = draft.body;
    if (draft.bodyLang !== 'text' && !has('content-type')) headers.push(['Content-Type', draft.bodyLang === 'xml' ? 'application/xml' : 'application/json']);
  }
  if (draft.timeoutMs !== undefined) spec.timeoutMs = draft.timeoutMs;
  if (draft.insecure !== undefined) spec.insecure = draft.insecure;
  if (draft.followRedirects !== undefined) spec.followRedirects = draft.followRedirects;
  return spec;
}
