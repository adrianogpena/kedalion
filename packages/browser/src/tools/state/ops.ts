// Cookie and storage operations over a CdpSession (used by the state tools here and by the UI routes of g16). Spec: browser.md L150-163.
import {
  clearSiteData as cdpClearSiteData,
  clearStorage,
  deleteIndexedDb,
  getStorageItems,
  listIndexedDb,
  originOf,
  removeStorageItem,
  setCookie as cdpSetCookie,
  setStorageItem,
  type CdpSession,
  type CookieInput,
  type StorageItem,
} from "@kedalion/cdp";
import { browserError } from "../../ext/g1";

export interface BrowserCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** Unix seconds; absent for a session cookie. */
  expires?: number;
  size: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
}

/** The browser-level `send` (CdpClient) for the all-cookies calls. */
export interface BrowserSend {
  send(method: string, params?: Record<string, unknown>): Promise<any>;
}

export type StorageClearKind = "local" | "session" | "indexeddb" | "site";

export const NO_WEB_STORAGE = "This page has no web storage.";

export const toCookie = (c: any): BrowserCookie => ({
  name: String(c.name),
  value: String(c.value ?? ""),
  domain: String(c.domain ?? ""),
  path: String(c.path ?? "/"),
  ...(typeof c.expires === "number" && c.expires > 0 ? { expires: c.expires } : {}),
  size: Number(c.size ?? 0),
  httpOnly: !!c.httpOnly,
  secure: !!c.secure,
  ...(c.sameSite ? { sameSite: String(c.sameSite) } : {}),
});

/** Cookies of the page URL (`page`, none for a non-http page) or of the whole browser (`all`, needs the browser-level client). */
export async function listCookies(session: CdpSession, client: BrowserSend | undefined, scope: "page" | "all", pageUrl: string): Promise<BrowserCookie[]> {
  if (scope === "all") {
    if (!client) throw browserError("browser_unavailable", "The browser is not running");
    const r = await client.send("Storage.getCookies");
    return ((r?.cookies ?? []) as unknown[]).map(toCookie);
  }
  if (!/^https?:/i.test(pageUrl)) return [];
  const r = await session.send("Network.getCookies", { urls: [pageUrl] });
  return ((r?.cookies ?? []) as unknown[]).map(toCookie);
}

export async function deleteCookie(session: CdpSession, c: { name: string; domain: string; path: string }): Promise<void> {
  await session.send("Network.deleteCookies", { name: c.name, domain: c.domain, path: c.path });
}

/** Deletes every cookie of the scope; returns how many. */
export async function clearCookies(session: CdpSession, client: BrowserSend | undefined, scope: "page" | "all", pageUrl: string): Promise<number> {
  const list = await listCookies(session, client, scope, pageUrl);
  if (scope === "all") {
    await client!.send("Storage.clearCookies");
    return list.length;
  }
  for (const c of list) await deleteCookie(session, c);
  return list.length;
}

export async function setCookie(session: CdpSession, input: CookieInput, pageUrl: string): Promise<void> {
  try {
    await cdpSetCookie(session, input, pageUrl);
  } catch (err) {
    throw browserError("invalid_args", err instanceof Error ? err.message : String(err));
  }
}

export interface StorageSnapshot {
  origin: string;
  local: StorageItem[];
  session: StorageItem[];
  indexedDb: string[];
}

/** Web storage of the page origin; null when the page has none (about:, chrome:, data:). */
export async function storageSnapshot(session: CdpSession, pageUrl: string): Promise<StorageSnapshot | null> {
  const origin = originOf(pageUrl);
  if (!origin) return null;
  const [local, sessionItems, indexedDb] = await Promise.all([
    getStorageItems(session, origin, "local").catch(() => [] as StorageItem[]),
    getStorageItems(session, origin, "session").catch(() => [] as StorageItem[]),
    listIndexedDb(session, origin).catch(() => [] as string[]),
  ]);
  return { origin, local, session: sessionItems, indexedDb };
}

function originOrThrow(pageUrl: string): string {
  const origin = originOf(pageUrl);
  if (!origin) throw browserError("invalid_args", NO_WEB_STORAGE);
  return origin;
}

export async function setStorageValue(session: CdpSession, pageUrl: string, kind: "local" | "session", key: string, value: string): Promise<void> {
  await setStorageItem(session, originOrThrow(pageUrl), kind, key, value);
}

/** One item (or IndexedDB database) of the page origin. */
export async function removeStorageValue(session: CdpSession, pageUrl: string, kind: "local" | "session" | "indexeddb", key: string): Promise<void> {
  const origin = originOrThrow(pageUrl);
  if (kind === "indexeddb") await deleteIndexedDb(session, origin, key);
  else await removeStorageItem(session, origin, kind, key);
}

/** All of one storage kind, or `site`: cookies, storage, IndexedDB, caches and service workers of the origin (+ HTTP cache with `includeCache`). */
export async function clearStorageKind(session: CdpSession, pageUrl: string, kind: StorageClearKind, opts: { includeCache?: boolean } = {}): Promise<void> {
  const origin = originOrThrow(pageUrl);
  if (kind === "site") await cdpClearSiteData(session, origin, { cache: !!opts.includeCache });
  else if (kind === "indexeddb") for (const name of await listIndexedDb(session, origin)) await deleteIndexedDb(session, origin, name);
  else await clearStorage(session, origin, kind);
}

const VALUE_CUT = 200;
const quote = (s: string) => (s.length > VALUE_CUT ? `${s.slice(0, VALUE_CUT)}... (${s.length} chars)` : s);

/** One cookie line of browser_cookies. */
export function cookieLine(c: BrowserCookie): string {
  return `${c.domain}${c.path}  ${c.name}=${c.value}  ${c.expires === undefined ? "session" : `expires ${new Date(c.expires * 1000).toISOString()}`}${c.httpOnly ? " HttpOnly" : ""}${c.secure ? " Secure" : ""}${c.sameSite ? ` SameSite=${c.sameSite}` : ""}`;
}

/** Text of browser_storage for the kinds asked (all three when `kind` is undefined). */
export function storageText(s: StorageSnapshot | null, kind?: "local" | "session" | "indexeddb"): string {
  if (!s) return NO_WEB_STORAGE;
  const out = [`Origin: ${s.origin}`];
  if (!kind || kind === "local") out.push(`localStorage (${s.local.length}):`, ...s.local.map((i) => `  ${i.key} = ${quote(i.value)}`));
  if (!kind || kind === "session") out.push(`sessionStorage (${s.session.length}):`, ...s.session.map((i) => `  ${i.key} = ${quote(i.value)}`));
  if (!kind || kind === "indexeddb") out.push(`IndexedDB (${s.indexedDb.length}):`, ...s.indexedDb.map((n) => `  ${n}`));
  return out.join("\n");
}
