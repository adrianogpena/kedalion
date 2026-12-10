// Cookie, storage and site-data routes (g16). Spec: browser.md L393, L295 (Clear site data). Operations are g13's helpers.
import { originOf } from "@kedalion/cdp";
import { route } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { clearCookies, clearStorageKind, deleteCookie, listCookies, removeStorageValue, setCookie, setStorageValue, storageSnapshot } from "../ext/g13";
import type { BrowserService, TabRecord } from "../types";
import type { RouteDeps } from "./deps";
import { impl, noWebStorage, tabOf } from "./helpers";

const id = z.string().min(1).max(40);
const scope = z.enum(["page", "all"]);
const webKind = z.enum(["local", "session"]);
const storeKind = z.enum(["local", "session", "indexeddb"]);
const key = z.string().min(1).max(2000);
const ok = z.strictObject({ ok: z.literal(true) });
const cookieOut = z.looseObject({ name: z.string(), value: z.string(), domain: z.string(), path: z.string() });

export const cookiesListRoute = route({ id: "browser.cookies.list", input: z.strictObject({ tab: id, scope }), output: z.strictObject({ cookies: z.array(cookieOut) }) });
export const cookiesDeleteRoute = route({
  id: "browser.cookies.delete",
  input: z.strictObject({ tab: id, name: z.string().min(1).max(2000), domain: z.string().max(500), path: z.string().max(2000) }),
  output: ok,
});
export const cookiesClearRoute = route({ id: "browser.cookies.clear", input: z.strictObject({ tab: id, scope }), output: z.strictObject({ removed: z.number() }) });
export const cookiesSetRoute = route({
  id: "browser.cookies.set",
  input: z.strictObject({
    tab: id,
    cookie: z.looseObject({
      name: z.string().min(1).max(2000),
      value: z.string().max(100_000),
      domain: z.string().max(500).optional(),
      path: z.string().max(2000).optional(),
      expires: z.number().optional(),
      httpOnly: z.boolean().optional(),
      secure: z.boolean().optional(),
      sameSite: z.enum(["Strict", "Lax", "None"]).optional(),
    }),
  }),
  output: ok,
});
export const storageListRoute = route({
  id: "browser.storage.list",
  input: z.strictObject({ tab: id }),
  output: z.looseObject({ origin: z.string(), local: z.array(z.unknown()), session: z.array(z.unknown()), indexedDb: z.array(z.string()) }),
});
export const storageSetRoute = route({ id: "browser.storage.set", input: z.strictObject({ tab: id, kind: webKind, key, value: z.string().max(5_000_000) }), output: ok });
export const storageRemoveRoute = route({ id: "browser.storage.remove", input: z.strictObject({ tab: id, kind: storeKind, key }), output: ok });
export const storageClearRoute = route({ id: "browser.storage.clear", input: z.strictObject({ tab: id, kind: storeKind }), output: ok });
export const storageClearOriginRoute = route({ id: "browser.storage.clearOrigin", input: z.strictObject({ tab: id, includeCache: z.boolean().optional() }), output: ok });
export const clearSiteDataRoute = route({
  id: "browser.clearSiteData",
  input: z.strictObject({}),
  output: z.strictObject({ freedBytes: z.number(), cancelled: z.boolean().optional() }),
});

const CONFIRM = {
  title: "Clear site data?",
  message: "The browser restarts and open pages reload. Cookies and logins stay.",
  ok: "Clear",
  danger: true,
} as const;

/** The tab and its session; storage routes need an http(s) page (`noWebStorage`). */
function webTab(svc: BrowserService, tab: string): TabRecord {
  const rec = tabOf(svc, tab);
  if (!originOf(rec.url)) throw noWebStorage();
  return rec;
}

export function stateRoutes(deps: RouteDeps): RouteImpl[] {
  return [
    impl(cookiesListRoute, deps, async (i, { svc }) => {
      const rec = tabOf(svc, i.tab);
      return { cookies: await listCookies(svc.session(rec.id), svc.client(), i.scope, rec.url) };
    }),
    impl(cookiesDeleteRoute, deps, async (i, { svc }) => {
      tabOf(svc, i.tab);
      await deleteCookie(svc.session(i.tab), { name: i.name, domain: i.domain, path: i.path });
      return { ok: true };
    }),
    impl(cookiesClearRoute, deps, async (i, { svc }) => {
      const rec = tabOf(svc, i.tab);
      return { removed: await clearCookies(svc.session(rec.id), svc.client(), i.scope, rec.url) };
    }),
    impl(cookiesSetRoute, deps, async (i, { svc }) => {
      const rec = tabOf(svc, i.tab);
      const c = i.cookie;
      await setCookie(
        svc.session(rec.id),
        {
          name: c.name,
          value: c.value,
          ...(c.domain ? { domain: c.domain } : {}),
          ...(c.path ? { path: c.path } : {}),
          ...(typeof c.expires === "number" && Number.isFinite(c.expires) && c.expires > 0 ? { expires: c.expires } : {}),
          httpOnly: c.httpOnly === true,
          secure: c.secure === true,
          ...(c.sameSite ? { sameSite: c.sameSite } : {}),
        },
        rec.url,
      );
      return { ok: true };
    }),
    impl(storageListRoute, deps, async (i, { svc }) => {
      const rec = webTab(svc, i.tab);
      const snapshot = await storageSnapshot(svc.session(rec.id), rec.url);
      if (!snapshot) throw noWebStorage();
      return snapshot;
    }),
    impl(storageSetRoute, deps, async (i, { svc }) => {
      const rec = webTab(svc, i.tab);
      await setStorageValue(svc.session(rec.id), rec.url, i.kind, i.key, i.value);
      return { ok: true };
    }),
    impl(storageRemoveRoute, deps, async (i, { svc }) => {
      const rec = webTab(svc, i.tab);
      await removeStorageValue(svc.session(rec.id), rec.url, i.kind, i.key);
      return { ok: true };
    }),
    impl(storageClearRoute, deps, async (i, { svc }) => {
      const rec = webTab(svc, i.tab);
      await clearStorageKind(svc.session(rec.id), rec.url, i.kind);
      return { ok: true };
    }),
    impl(storageClearOriginRoute, deps, async (i, { svc }) => {
      const rec = webTab(svc, i.tab);
      await clearStorageKind(svc.session(rec.id), rec.url, "site", { includeCache: i.includeCache === true });
      return { ok: true };
    }),
    impl(
      clearSiteDataRoute,
      deps,
      async (_i, { svc, signal }) => {
        if (deps.confirm) {
          const answer = await deps.confirm(CONFIRM, { signal });
          if (!answer.ok) return { freedBytes: 0, cancelled: true };
        }
        return svc.clearSiteData();
      },
      { start: false },
    ),
  ];
}
