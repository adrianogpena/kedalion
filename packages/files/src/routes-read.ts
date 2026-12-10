import { stat } from "node:fs/promises";
import { route } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { notADir } from "./confine";
import { fsHolder } from "./holder";
import { LIST_SORTS, list, read, sqlite, statEntry, tail } from "./read";
import { MAX_NAME_HITS, MAX_SEARCH_HITS, searchTree } from "./search";

const where = { root: z.string().min(1).max(200), path: z.string().max(4096) };
const target = z.strictObject(where);
const loose = z.looseObject({});

export const listRoute = route({
  id: "files.list",
  input: z.strictObject({
    ...where,
    exclude: z.array(z.string().min(1).max(200)).max(100).optional(),
    all: z.boolean().optional(),
    sort: z.enum(LIST_SORTS).optional(),
  }),
  output: z.strictObject({ entries: z.array(loose) }),
});
export const statRoute = route({ id: "files.stat", input: target, output: loose });
export const readRoute = route({ id: "files.read", input: target, output: loose });
export const tailRoute = route({
  id: "files.tail",
  input: z.strictObject({
    ...where,
    from: z.number().int().min(0).optional(),
    max: z.number().int().optional(),
  }),
  output: loose,
});
export const sqliteRoute = route({
  id: "files.sqlite",
  input: z.strictObject({ ...where, table: z.string().max(500).optional(), offset: z.number().int().min(0).optional() }),
  output: loose,
});

const hit = z.strictObject({
  path: z.string(),
  kind: z.enum(["file", "dir"]),
  line: z.number().optional(),
  text: z.string().optional(),
});
export const searchRoute = route({
  id: "files.search",
  input: z.strictObject({
    root: where.root,
    path: where.path.optional(),
    q: z.string().max(1000),
    content: z.boolean(),
    exclude: z.array(z.string().min(1).max(200)).max(100),
  }),
  output: z.null(),
  stream: hit,
});
export const namesRoute = route({
  id: "files.names",
  input: z.strictObject({ root: where.root, path: where.path.optional(), exclude: z.array(z.string().min(1).max(200)).max(100) }),
  output: z.null(),
  stream: hit,
});

async function* walk(
  input: { root: string; path?: string; q: string; content: boolean; exclude: string[] },
  signal: AbortSignal,
  cap: number,
): AsyncGenerator<unknown> {
  const fs = fsHolder.get();
  const loc = await fs.locate(input.root, input.path ?? "", { mustExist: true, readOut: true });
  if (!(await stat(loc.real)).isDirectory()) throw notADir();
  let count = 0;
  for await (const h of searchTree({ abs: loc.real, rel: loc.segments.join("/") }, { q: input.q, content: input.content, exclude: input.exclude, now: fs.now() }, signal)) {
    yield h;
    if (++count >= cap) break;
  }
}

/** The read side of the `files` service: `files.list`, `.stat`, `.read`, `.tail`, `.sqlite`, `.search` (stream), `.names` (stream). */
export const readRoutes: RouteImpl[] = [
  { def: listRoute, handler: (i: { root: string; path: string; exclude?: string[]; all?: boolean; sort?: (typeof LIST_SORTS)[number] }) => list(fsHolder.get(), i.root, i.path, i) },
  { def: statRoute, handler: (i: { root: string; path: string }) => statEntry(fsHolder.get(), i.root, i.path) },
  { def: readRoute, handler: (i: { root: string; path: string }) => read(fsHolder.get(), i.root, i.path) },
  { def: tailRoute, handler: (i: { root: string; path: string; from?: number; max?: number }) => tail(fsHolder.get(), i.root, i.path, i) },
  { def: sqliteRoute, handler: (i: { root: string; path: string; table?: string; offset?: number }) => sqlite(fsHolder.get(), i.root, i.path, i) },
  {
    def: searchRoute,
    handler: (i: { root: string; path?: string; q: string; content: boolean; exclude: string[] }, rc: { signal: AbortSignal }) => walk(i, rc.signal, MAX_SEARCH_HITS),
  },
  {
    def: namesRoute,
    handler: (i: { root: string; path?: string; exclude: string[] }, rc: { signal: AbortSignal }) =>
      walk({ ...i, q: "", content: false }, rc.signal, MAX_NAME_HITS),
  },
];
