import { route } from "@kedalion/contract";
import { late, type Db, type RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { journalHolder } from "./journal";
import { getLayout, setLayout } from "./layout";

/** The database, set in `start`. */
export const explorerDb = late<Db>("explorer module");

const okOut = z.strictObject({ ok: z.literal(true) });
const tabId = z.string().min(1).max(200);

export const layoutGetRoute = route({
  id: "explorer.layout.get",
  input: z.strictObject({}),
  output: z.strictObject({ json: z.unknown().nullable() }),
});
export const layoutSetRoute = route({
  id: "explorer.layout.set",
  input: z.strictObject({ json: z.record(z.string(), z.unknown()) }),
  output: okOut,
});
export const journalPutRoute = route({
  id: "explorer.journal.put",
  input: z.strictObject({ tabId, entry: z.record(z.string(), z.unknown()) }),
  output: okOut,
  bodyCap: 16_000_000,
});
export const journalDeleteRoute = route({
  id: "explorer.journal.delete",
  input: z.strictObject({ tabId }),
  output: okOut,
});
export const journalListRoute = route({
  id: "explorer.journal.list",
  input: z.strictObject({}),
  output: z.strictObject({ entries: z.array(z.record(z.string(), z.unknown())) }),
});

export const explorerRoutes: RouteImpl[] = [
  { def: layoutGetRoute, handler: () => ({ json: getLayout(explorerDb.get()) }) },
  {
    def: layoutSetRoute,
    handler: (i: { json: unknown }) => {
      setLayout(explorerDb.get(), i.json);
      return { ok: true as const };
    },
  },
  {
    def: journalPutRoute,
    handler: (i: { tabId: string; entry: Record<string, unknown> }) => {
      journalHolder.get().put(i.tabId, i.entry);
      return { ok: true as const };
    },
  },
  {
    def: journalDeleteRoute,
    handler: (i: { tabId: string }) => {
      journalHolder.get().delete(i.tabId);
      return { ok: true as const };
    },
  },
  { def: journalListRoute, handler: () => ({ entries: journalHolder.get().list() }) },
];
