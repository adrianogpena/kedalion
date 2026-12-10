import { AppError, route } from "@kedalion/contract";
import { errorResponse, jsonResponse, type RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { badRequest, fsError } from "./confine";
import { TEXT_ENCODINGS } from "./encoding";
import { copy, create, move, openDefault, remove, rename, reveal, saveNew, upload, write, writeHolder } from "./write";

const where = { root: z.string().min(1).max(200), path: z.string().max(4096) };
const loose = z.looseObject({});
const encoding = z.enum(TEXT_ENCODINGS as [string, ...string[]]);
const onExisting = z.enum(["replace", "keepBoth"]);

export const createRoute = route({
  id: "files.create",
  input: z.strictObject({ ...where, kind: z.enum(["file", "dir"]), text: z.string().optional() }),
  output: loose,
  bodyCap: 16_000_000,
});
export const writeRoute = route({
  id: "files.write",
  input: z.strictObject({
    ...where,
    text: z.string(),
    encoding: encoding.optional(),
    expected: z.strictObject({ etag: z.string(), hash: z.string() }).optional(),
    unlock: z.boolean().optional(),
  }),
  output: loose,
  bodyCap: 16_000_000,
});
export const renameRoute = route({
  id: "files.rename",
  input: z.strictObject({ ...where, name: z.string().min(1).max(255) }),
  output: loose,
});
export const moveRoute = route({
  id: "files.move",
  input: z.strictObject({
    root: where.root,
    from: where.path,
    to: where.path,
    toRoot: where.root.optional(),
    onExisting: onExisting.optional(),
  }),
  output: loose,
});
export const copyRoute = route({
  id: "files.copy",
  input: z.strictObject({ root: where.root, from: where.path, to: where.path, toRoot: where.root.optional() }),
  output: loose,
});
export const deleteRoute = route({
  id: "files.delete",
  input: z.strictObject({ root: where.root, paths: z.array(where.path).max(1000) }),
  output: loose,
});
export const saveNewRoute = route({
  id: "files.saveNew",
  input: z.strictObject({
    text: z.string(),
    encoding: encoding.optional(),
    eol: z.enum(["CRLF", "LF", "CR"]).optional(),
    target: z.string().max(4096).optional(),
    path: z.string().max(4096).optional(),
  }),
  output: loose,
  bodyCap: 16_000_000,
});
export const revealRoute = route({ id: "files.reveal", input: z.strictObject(where), output: loose });
export const openRoute = route({ id: "files.open", input: z.strictObject(where), output: loose });

const d = () => writeHolder.get();

type Bag = Record<string, unknown>;
const impl = <I>(def: RouteImpl["def"], fn: (i: I) => unknown): RouteImpl => ({ def, handler: fn as RouteImpl["handler"] });

/** `files.create/write/rename/move/copy/delete/saveNew/reveal/open`; `upload` is `uploadHandler` (bytes), `extract`/`compress` are in routes-archive. */
export const writeRoutes: RouteImpl[] = [
  impl<Bag>(createRoute, (i) => create(d(), i as Parameters<typeof create>[1])),
  impl<Bag>(writeRoute, (i) => write(d(), i as unknown as Parameters<typeof write>[1])),
  impl<Bag>(renameRoute, (i) => rename(d(), i as Parameters<typeof rename>[1])),
  impl<Bag>(moveRoute, (i) => move(d(), i as Parameters<typeof move>[1])),
  impl<Bag>(copyRoute, (i) => copy(d(), i as Parameters<typeof copy>[1])),
  impl<Bag>(deleteRoute, (i) => remove(d(), i as Parameters<typeof remove>[1])),
  impl<Bag>(saveNewRoute, (i) => saveNew(d(), i as unknown as Parameters<typeof saveNew>[1])),
  impl<Bag>(revealRoute, (i) => reveal(d(), i as Parameters<typeof reveal>[1])),
  impl<Bag>(openRoute, (i) => openDefault(d(), i as Parameters<typeof openDefault>[1])),
];

/** `POST /api/fs/upload?root=&path=&onExisting=`; the body is the file's bytes. The shell wires it (P3). */
export async function uploadHandler(req: Request, url: URL): Promise<Response> {
  try {
    const root = url.searchParams.get("root");
    const path = url.searchParams.get("path");
    const existing = url.searchParams.get("onExisting");
    if (root === null || path === null || (existing !== null && !onExisting.safeParse(existing).success)) throw badRequest();
    const header = req.headers.get("content-length");
    const declared = header === null ? undefined : Number(header);
    const entry = await upload(d(), {
      root,
      path,
      onExisting: (existing ?? undefined) as "replace" | "keepBoth" | undefined,
      body: req.body as unknown as AsyncIterable<Uint8Array> | null,
      declared,
    });
    return jsonResponse(entry);
  } catch (err) {
    const e = fsError(err);
    return errorResponse(e instanceof AppError ? e : new AppError("internal", "internal", "Something went wrong."));
  }
}
