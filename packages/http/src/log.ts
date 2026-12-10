import type { DataStore, HttpLogRow } from "@kedalion/contract/data-store";

/** Userinfo password and secret values of the URL masked (`{{name}}` for a secret value, `***` for a password). */
export function maskUrl(url: string, secrets: Map<string, string>): string {
  let out = url;
  for (const [name, value] of [...secrets].sort((a, b) => b[1].length - a[1].length)) {
    if (value.length >= 6) out = out.split(value).join(`{{${name}}}`);
  }
  return out.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/@:\s]*):[^/@\s]*@/i, "$1:***@");
}

export const isWrite = (method: string) => !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());

/** One `http_log` row; a failing store never fails the request. */
export function appendHttpLog(store: DataStore | undefined, row: HttpLogRow, warn?: (message: string) => void): void {
  if (!store) return;
  try {
    store.httpLog.append(row);
  } catch (e) {
    warn?.(`http log failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}
