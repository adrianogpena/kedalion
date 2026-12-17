// Favorites and site-knowledge routes (g16). They read the stores only and do not start the browser. Spec: browser.md L229-231, L394.
import { route } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { FAVORITES_MAX, type BrowserStores } from "../ext/g1";
import { assertLearningAllowed, checkExtractor, checkNote, parseStoredFields, pageOrigin } from "../ext/g10";
import { checkName } from "../knowledge/validate";
import type { RouteDeps } from "./deps";
import { badRequest, impl } from "./helpers";

const ok = z.strictObject({ ok: z.literal(true) });
const kind = z.enum(["note", "target", "extractor"]);
const origin = z.string().min(1).max(300);
const target = z.strictObject({ text: z.string().optional(), selector: z.string().optional(), label: z.string().optional() });

export const favoritesGetRoute = route({ id: "browser.favorites.get", input: z.strictObject({}), output: z.strictObject({ favorites: z.array(z.string()) }) });
export const favoritesSetRoute = route({
  id: "browser.favorites.set",
  input: z.strictObject({ favorites: z.array(z.string().max(4000).regex(/^https?:\/\//i)).max(FAVORITES_MAX) }),
  output: ok,
});
export const siteListRoute = route({
  id: "browser.site.list",
  input: z.strictObject({}),
  output: z.strictObject({
    origins: z.array(
      z.strictObject({
        origin: z.string(),
        notes: z.array(z.strictObject({ name: z.string(), text: z.string(), updatedAt: z.number() })),
        targets: z.array(z.looseObject({ name: z.string() })),
        extractors: z.array(z.strictObject({ name: z.string(), fields: z.array(z.unknown()), updatedAt: z.number() })),
      }),
    ),
  }),
});
export const siteSetRoute = route({
  id: "browser.site.set",
  input: z.strictObject({ kind, origin, name: z.string().min(1).max(200), value: z.unknown() }),
  output: ok,
});
export const siteRemoveRoute = route({
  id: "browser.site.remove",
  input: z.strictObject({ kind: kind.optional(), origin, name: z.string().min(1).max(200).optional() }),
  output: z.strictObject({ removed: z.number() }),
});

function siteList(stores: BrowserStores) {
  const origins = new Set<string>();
  const notes = stores.notes.list();
  const extractors = stores.extractors.list();
  const targets = stores.targets.list();
  for (const r of [...notes, ...extractors, ...targets]) origins.add(r.origin);
  return [...origins].sort().map((o) => ({
    origin: o,
    notes: notes.filter((n) => n.origin === o).map((n) => ({ name: n.name, text: n.text, updatedAt: n.updatedAt })),
    targets: targets.filter((t) => t.origin === o).map(({ origin: _o, ...t }) => t),
    extractors: extractors.filter((x) => x.origin === o).map((x) => ({ name: x.name, fields: parseStoredFields(x.text), updatedAt: x.updatedAt })),
  }));
}

export function siteRoutes(deps: RouteDeps): RouteImpl[] {
  const none = { start: false };
  return [
    impl(favoritesGetRoute, deps, () => ({ favorites: deps.stores().favorites.get() }), none),
    impl(
      favoritesSetRoute,
      deps,
      (i) => {
        deps.stores().favorites.set(i.favorites);
        return { ok: true };
      },
      none,
    ),
    impl(siteListRoute, deps, () => ({ origins: siteList(deps.stores()) }), none),
    impl(
      siteSetRoute,
      deps,
      (i) => {
        const stores = deps.stores();
        if (pageOrigin(i.origin) !== i.origin && !(i.origin.startsWith("profile:") && deps.profiles?.().some((p) => `profile:${p.name}` === i.origin))) throw badRequest();
        const name = checkName(i.name, "An entry");
        if (deps.knowledgeSites) assertLearningAllowed(deps.knowledgeSites(), i.origin);
        if (i.kind === "note") {
          if (typeof i.value !== "string") throw badRequest();
          stores.notes.put(i.origin, name, checkNote(stores, i.origin, name, i.value));
        } else if (i.kind === "target") {
          const t = target.safeParse(i.value);
          if (!t.success) throw badRequest();
          const def = Object.fromEntries(Object.entries(t.data).filter(([, v]) => typeof v === "string" && v.trim()));
          if (Object.keys(def).length !== 1) throw badRequest();
          stores.targets.set(i.origin, name, def);
        } else {
          const fields = checkExtractor(stores, i.origin, name, i.value);
          stores.extractors.put(i.origin, name, JSON.stringify(fields));
        }
        return { ok: true };
      },
      none,
    ),
    impl(
      siteRemoveRoute,
      deps,
      (i) => {
        const stores = deps.stores();
        if (i.kind === undefined && i.name !== undefined) throw badRequest();
        const kinds = i.kind ? [i.kind] : (["note", "target", "extractor"] as const);
        let removed = 0;
        for (const k of kinds) {
          const names = (k === "note" ? stores.notes : k === "extractor" ? stores.extractors : stores.targets).list(i.origin).map((r) => r.name);
          for (const n of i.name === undefined ? names : [i.name]) {
            const gone = k === "note" ? stores.notes.remove(i.origin, n) : k === "extractor" ? stores.extractors.remove(i.origin, n) : stores.targets.remove(i.origin, n);
            if (gone) removed++;
          }
        }
        return { removed };
      },
      none,
    ),
  ];
}
