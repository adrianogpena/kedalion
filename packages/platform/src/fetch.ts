/** `fetch` with TLS verification off when `insecure` is true. */
export function insecureFetch(url: string | URL | Request, init: RequestInit | undefined, insecure: boolean): Promise<Response> {
  if (!insecure) return fetch(url, init);
  return fetch(url, { ...init, tls: { rejectUnauthorized: false } } as RequestInit);
}
