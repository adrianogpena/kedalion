// Wire types of the `browser.*` UI routes (types only, node-free, no zod). Spec: browser.md L389-402 (§ UI RPC and sockets).
// Route names are given without the `browser.` prefix. Web code imports this with `import type`.
import type { BrowserTabInfo } from "./browser-protocol";

export type BrowserState = "stopped" | "starting" | "running" | "failed";

export interface BrowserStatus {
  state: BrowserState | (string & {});
  error?: string;
  capabilities?: { channel: string; devtoolsFrontend: boolean; trace: boolean };
}

export type BrowserConsoleLevel = "log" | "info" | "warn" | "error" | "debug";

export interface BrowserConsoleEntry {
  id: number;
  ts: number;
  level: BrowserConsoleLevel;
  text: string;
  source?: { url: string; line: number };
  args: string[];
  stack?: string;
  frame?: string;
}

export interface BrowserNetworkEntry {
  id: number;
  requestId: string;
  method: string;
  url: string;
  status?: number;
  type?: string;
  mime?: string;
  size: number;
  timing?: number;
  failed?: string;
  done: boolean;
  startedAt?: number;
  protocol?: string;
  resourceTiming?: Record<string, number>;
  fromCache?: boolean;
  frame?: string;
}

export interface BrowserEmulation {
  preset?: string;
  width?: number;
  height?: number;
  dpr?: number;
  mobile?: boolean;
  userAgent?: string;
  locale?: string;
  timezone?: string;
  cacheDisabled?: boolean;
  network?: "offline" | "slow3g" | "fast3g";
}

export interface BrowserRule {
  id: string;
  enabled: boolean;
  pattern: string;
  action: "block" | "mock" | "modify";
  status?: number;
  contentType?: string;
  body?: string;
  delayMs?: number;
  headers?: Record<string, string>;
  hits?: number;
}

export interface BrowserCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
  size: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
}

export interface SelectOption {
  value: string;
  label: string;
  selected: boolean;
  disabled: boolean;
}

export interface StorageItem {
  key: string;
  value: string;
}

export interface SiteTarget {
  name: string;
  text?: string;
  selector?: string;
  label?: string;
}

export interface SiteKnowledge {
  origin: string;
  notes: { name: string; text: string; updatedAt: number }[];
  targets: SiteTarget[];
  extractors: { name: string; fields: unknown[]; updatedAt: number }[];
}

export interface NetworkDetail {
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  postData?: string;
  body?: string;
  base64?: boolean;
  truncated?: boolean;
  mime?: string;
  bodyBytes?: number;
  frames?: unknown[];
  blockedCookies?: string[];
}

type Ok = { ok: true };
type Kind = "console" | "network";
type CookieScope = "page" | "all";

export interface BrowserRoutes {
  "tabs.list": { input: Record<string, never>; reply: { tabs: BrowserTabInfo[]; active: string | null } };
  /** `url` is free text (address or search); empty text opens `about:blank`. */
  "tabs.open": { input: { url?: string; activate?: boolean }; reply: { tab: BrowserTabInfo; reused: boolean } };
  "tabs.close": { input: { id: string; force?: boolean }; reply: Ok };
  /** A pinned tab is never closed and is listed in `errors` with code `pinned`. */
  "tabs.closeMany": {
    input: { ids: string[]; force?: boolean };
    reply: { closed: string[]; errors: { id: string; code: string; message: string }[] };
  };
  "tabs.closeStale": { input: { only?: "ended" }; reply: { closed: string[] } };
  "tabs.activate": { input: { id: string }; reply: Ok };
  /** Exactly one of `url` (free text) and `action`. */
  "tabs.navigate": {
    input: { id: string; url?: string; action?: "back" | "forward" | "reload" | "stop" };
    reply: { ok: true; url?: string };
  };
  "tabs.pin": { input: { id: string; on: boolean; force?: boolean }; reply: Ok };
  openFile: { input: { root: string; path: string }; reply: { tab: BrowserTabInfo; reused: boolean } };
  eval: { input: { tab: string; expression: string }; reply: { ok: boolean; text: string; type: string; value?: unknown } };
  status: { input: Record<string, never>; reply: BrowserStatus };
  "fileChooser.answer": { input: { tab: string; id: string; paths: string[] }; reply: Ok };
  "devtools.ticket": { input: { tab: string }; reply: { ticket: string; url: string } };
  "stream.ticket": { input: Record<string, never>; reply: { ticket: string } };
  clearSiteData: { input: Record<string, never>; reply: { freedBytes: number; cancelled?: boolean } };
  "debugger.resume": { input: { tab: string }; reply: Ok };

  "favorites.get": { input: Record<string, never>; reply: { favorites: string[] } };
  "favorites.set": { input: { favorites: string[] }; reply: Ok };
  "site.list": { input: Record<string, never>; reply: { origins: SiteKnowledge[] } };
  "site.set": { input: { kind: "note" | "target" | "extractor"; origin: string; name: string; value: unknown }; reply: Ok };
  "site.remove": { input: { kind?: "note" | "target" | "extractor"; origin: string; name?: string }; reply: { removed: number } };

  "network.detail": { input: { tab: string; id: number }; reply: { detail: NetworkDetail | null } };
  "network.ops": { input: { tab: string; text?: string }; reply: { ops: Record<string, string>; matches: number[] | null } };
  "logs.clear": { input: { tab: string; kind: Kind }; reply: Ok };
  "logs.preserve": { input: { tab: string; kind: Kind; on: boolean }; reply: Ok };
  "har.export": { input: { tab: string }; reply: { path: string; count: number } };
  "rules.get": { input: Record<string, never>; reply: { rules: BrowserRule[] } };
  "rules.set": { input: { rules: (Partial<BrowserRule> & Pick<BrowserRule, "id" | "pattern" | "action">)[] }; reply: { rules: BrowserRule[] } };
  "emulation.get": { input: { tab: string }; reply: { emulation: BrowserEmulation | null } };
  "emulation.set": { input: { tab: string; emulation: BrowserEmulation | null }; reply: { emulation: BrowserEmulation | null } };

  "cookies.list": { input: { tab: string; scope: CookieScope }; reply: { cookies: BrowserCookie[] } };
  "cookies.delete": { input: { tab: string; name: string; domain: string; path: string }; reply: Ok };
  "cookies.clear": { input: { tab: string; scope: CookieScope }; reply: { removed: number } };
  "cookies.set": {
    input: {
      tab: string;
      cookie: {
        name: string;
        value: string;
        domain?: string;
        path?: string;
        expires?: number;
        httpOnly?: boolean;
        secure?: boolean;
        sameSite?: "Strict" | "Lax" | "None";
      };
    };
    reply: Ok;
  };
  "storage.list": { input: { tab: string }; reply: { origin: string; local: StorageItem[]; session: StorageItem[]; indexedDb: string[] } };
  "storage.set": { input: { tab: string; kind: "local" | "session"; key: string; value: string }; reply: Ok };
  "storage.remove": { input: { tab: string; kind: "local" | "session" | "indexeddb"; key: string }; reply: Ok };
  "storage.clear": { input: { tab: string; kind: "local" | "session" | "indexeddb" }; reply: Ok };
  "storage.clearOrigin": { input: { tab: string; includeCache?: boolean }; reply: Ok };
}
