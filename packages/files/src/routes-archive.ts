import { mkdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { route } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { type Archives, createArchives, linksOut, archiveUnsafe, mixedParents } from "./archive";
import { assertPaths, badPath, badRequest, exists, fold, freeName, fsError, notAFile, present, validName } from "./confine";
import { fsHolder } from "./holder";
import { writeHolder } from "./write";

const where = { root: z.string().min(1).max(200), path: z.string().max(4096) };
const loose = z.looseObject({});

export const archiveRoute = route({ id: "files.archive", input: z.strictObject(where), output: loose });
export const extractRoute = route({
  id: "files.extract",
  input: z.strictObject({ ...where, to: z.string().min(1).max(4096) }),
  output: loose,
});
export const compressRoute = route({
  id: "files.compress",
  input: z.strictObject({
    root: where.root,
    paths: z.array(where.path).min(1).max(1000),
    format: z.enum(["zip", "7z"]),
    name: z.string().min(1).max(255).optional(),
  }),
  output: loose,
});

/** The 7z runner the routes use; tests replace `archives`. */
export const archiveRuntime: { archives: Archives } = { archives: createArchives() };

async function fileOf(root: string, path: string) {
  const loc = await fsHolder.get().locate(root, path, { mustExist: true, readOut: true });
  const st = await stat(loc.real).catch((err) => {
    throw fsError(err);
  });
  if (st.isDirectory()) throw notAFile();
  return loc;
}

export async function archiveList(root: string, path: string) {
  const loc = await fileOf(root, path);
  return archiveRuntime.archives.listArchive(loc.real);
}

/** `to` must not exist; anything that unpacks to a place outside it, or fails half way, removes the folder again. */
export async function extract(root: string, path: string, toRel: string): Promise<{ path: string }> {
  const fs = fsHolder.get();
  const src = await fileOf(root, path);
  const dest = await fs.locate(root, toRel);
  if (!dest.segments.length) throw exists();
  const to = dest.entryPath;
  if (await present(to)) throw exists();
  await fs.recheck(dest, { destructive: true });
  await mkdir(dirname(to), { recursive: true });
  await fs.recheck(dest, { destructive: true });
  try {
    await mkdir(to);
  } catch (err) {
    throw fsError(err);
  }
  try {
    await archiveRuntime.archives.extractArchive(src.real, to);
    if (await linksOut(to)) throw archiveUnsafe();
  } catch (err) {
    await rm(to, { recursive: true, force: true }).catch(() => {});
    throw fsError(err);
  }
  return { path: dest.segments.join("/") };
}

export async function compress(root: string, paths: string[], format: "zip" | "7z", name?: string): Promise<{ path: string; name: string }> {
  const fs = fsHolder.get();
  assertPaths(paths);
  if (name !== undefined && !validName(name)) throw badPath();
  const located = await Promise.all(paths.map((p) => fs.locate(root, p, { destructive: true, mustExist: true })));
  const entries = located.map((l) => l.entryPath);
  const parent = dirname(entries[0]!);
  if (entries.some((e) => fold(dirname(e)) !== fold(parent))) throw mixedParents();
  const names = [...new Set(entries.map((e) => basename(e)))];
  let file: string;
  if (name !== undefined) {
    file = join(parent, name);
    if (await present(file)) throw exists();
  } else {
    const base = entries.length === 1 ? basename(entries[0]!) : basename(parent);
    file = await freeName(join(parent, `${base}.${format}`), false);
  }
  const staged = `${file}.compress-${crypto.randomUUID()}`;
  try {
    for (const l of located) await fs.recheck(l, { destructive: true });
    await archiveRuntime.archives.compressArchive(parent, names, staged, format);
    if (await present(file)) throw exists();
    for (const l of located) await fs.recheck(l, { destructive: true });
    await writeHolder.get().rename(staged, file);
  } catch (err) {
    throw fsError(err);
  } finally {
    await rm(staged, { force: true }).catch(() => {});
  }
  const rel = [...located[0]!.segments.slice(0, -1), basename(file)].join("/");
  return { path: rel, name: basename(file) };
}

export const archiveRoutes: RouteImpl[] = [
  { def: archiveRoute, handler: (i: { root: string; path: string }) => archiveList(i.root, i.path) },
  { def: extractRoute, handler: (i: { root: string; path: string; to: string }) => extract(i.root, i.path, i.to) },
  {
    def: compressRoute,
    handler: (i: { root: string; paths: string[]; format: "zip" | "7z"; name?: string }) => {
      if (!i.paths.length) throw badRequest();
      return compress(i.root, i.paths, i.format, i.name);
    },
  },
];
