import { createHash } from "node:crypto";
import { chmod, cp, lstat, mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { AppError } from "@kedalion/contract";
import { late } from "@kedalion/core";
import { openWithDefault, revealInFolder } from "@kedalion/platform/open";
import { renameWithRetry } from "@kedalion/platform/rename-retry";
import { PlatformError } from "@kedalion/platform/vault";
import { moveToTrash } from "@kedalion/platform/trash";
import {
  assertPaths,
  badPath,
  badRequest,
  errno,
  exists,
  fileNotFound,
  fileReadOnly,
  fold,
  freeName,
  fsError,
  isMissing,
  notAFile,
  ownerWritable,
  present,
  segmentsOf,
  validName,
} from "./confine";
import { encodeText, TEXT_ENCODINGS, type Eol, type TextEncodingId } from "./encoding";
import { fsHolder } from "./holder";
import { etagOf } from "./read";
import type { FsEntry, Located, RootedFs } from "./service";

export const MAX_UPLOAD_BYTES = 200_000_000;

export const fileChanged = () => new AppError("invalid", "fileChanged", "The file was changed on disk since it was opened.");
export const notASaveTarget = () => new AppError("forbidden", "notASaveTarget", "Choose where to save first.");
export const moveIntoSelf = (text = "A folder can't be moved into itself.") => new AppError("invalid", "moveIntoSelf", text);
export const moveIntoParent = () => new AppError("invalid", "moveIntoParent", "A folder can't replace the folder it is in.");
export const multiDeleteOff = () => new AppError("invalid", "multiDeleteOff", "Delete one item at a time.");
export const uploadTooLarge = () => new AppError("invalid", "uploadTooLarge", "The file is too large (200 MB at most).");
export const uploadTruncated = () => new AppError("invalid", "uploadTruncated", "The upload stopped before the whole file arrived.");
export const notADirectory = () => new AppError("invalid", "notADirectory", "The path is not a folder.");

export interface WriteDeps {
  fs: RootedFs;
  trash(paths: string[]): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  reveal(path: string): void;
  open(path: string): void;
  dialog: { takeSaveTarget(path: string): boolean };
  /** Save targets named earlier in this server run. */
  saved: Set<string>;
  /** Multi-delete is off (a constant of the spec); tests switch it on. */
  multiDelete?: boolean;
}

/** Set by the module's `start`. */
export const writeHolder = late<WriteDeps>("files write side");

export function defaultWriteDeps(fs: RootedFs, dialog: WriteDeps["dialog"]): WriteDeps {
  return {
    fs,
    trash: (paths) => moveToTrash(paths),
    rename: (from, to) => renameWithRetry(from, to),
    reveal: (path) => revealInFolder(path),
    open: (path) => openWithDefault(path),
    dialog,
    saved: new Set(),
  };
}

/** A PlatformError as the `invalid` AppError the UI translates; anything else through `fsError`. */
function mapped(err: unknown): never {
  if (err instanceof PlatformError) throw new AppError("invalid", err.code, err.message, err.detail);
  throw fsError(err);
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    return mapped(err);
  }
}

export type Written = FsEntry & { etag: string };

async function entryOf(d: WriteDeps, path: string, name: string, realRoot: string): Promise<Written> {
  const entry = await d.fs.describe(path, name, realRoot);
  const st = await stat(path).catch(() => null);
  if (!entry || !st) throw fileNotFound();
  return { ...entry, etag: etagOf(st) };
}

const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Writes `data` next to `target` as `<name>.kd-tmp`, then renames it over; the temp file is removed on any failure. */
export async function writeAtomic(d: Pick<WriteDeps, "rename">, target: string, data: Uint8Array, mode?: number): Promise<void> {
  const tmp = `${target}.kd-tmp`;
  try {
    await writeFile(tmp, data);
    if (mode !== undefined) await chmod(tmp, mode & 0o7777).catch(() => {});
    await d.rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export interface WriteInput {
  root: string;
  path: string;
  text: string;
  encoding?: TextEncodingId;
  expected?: { etag: string; hash: string };
  unlock?: boolean;
}

export function write(d: WriteDeps, i: WriteInput): Promise<Written> {
  return guarded(async () => {
    const encoding = i.encoding ?? "utf8";
    if (!TEXT_ENCODINGS.includes(encoding)) throw badRequest();
    const loc = await d.fs.locate(i.root, i.path);
    if (!loc.segments.length) throw notAFile();
    const bytes = encodeText(i.text, encoding);
    const st = await stat(loc.real).catch((err) => {
      if (isMissing(err)) return null;
      throw err;
    });
    if (st?.isDirectory()) throw notAFile();
    if (i.expected) {
      if (!st) throw fileChanged();
      if (etagOf(st) !== i.expected.etag && hashOf(await readFile(loc.real)) !== i.expected.hash) throw fileChanged();
    }
    if (!st && !(await stat(dirname(loc.real)).then((p) => p.isDirectory(), () => false))) throw fileNotFound();
    if (st && !ownerWritable(st.mode)) {
      if (i.unlock !== true) throw fileReadOnly();
      await d.fs.recheck(loc);
      await chmod(loc.real, st.mode | 0o200);
    }
    await d.fs.recheck(loc);
    await writeAtomic(d, loc.real, bytes, st ? (ownerWritable(st.mode) ? st.mode : st.mode | 0o200) : undefined);
    return entryOf(d, loc.real, basename(loc.abs), loc.realRoot);
  });
}

export function create(d: WriteDeps, i: { root: string; path: string; kind: "file" | "dir"; text?: string }): Promise<Written> {
  return guarded(async () => {
    const loc = await d.fs.locate(i.root, i.path);
    if (!loc.segments.length) throw exists();
    await d.fs.recheck(loc);
    await mkdir(dirname(loc.real), { recursive: true });
    await d.fs.recheck(loc);
    if (i.kind === "dir") await mkdir(loc.real);
    else await writeFile(loc.real, i.text ?? "", { flag: "wx" });
    return entryOf(d, loc.real, basename(loc.abs), loc.realRoot);
  });
}

export interface UploadInput {
  root: string;
  path: string;
  onExisting?: "replace" | "keepBoth";
  body: AsyncIterable<Uint8Array> | null;
  /** The declared `Content-Length`, when the request had one. */
  declared?: number;
}

export function upload(d: WriteDeps, i: UploadInput): Promise<Written> {
  return guarded(async () => {
    if (i.declared !== undefined && !(Number.isSafeInteger(i.declared) && i.declared >= 0)) throw badRequest();
    if (i.declared !== undefined && i.declared > MAX_UPLOAD_BYTES) throw uploadTooLarge();
    const loc = await d.fs.locate(i.root, i.path);
    if (!loc.segments.length) throw badPath();
    let to = loc.entryPath;
    const old = await lstat(to).catch(() => null);
    if (old) {
      if (!i.onExisting) throw exists();
      if (i.onExisting === "keepBoth") to = await freeName(to, false);
      else if (old.isDirectory()) throw notAFile();
    }
    const replacing = !!old && i.onExisting === "replace";
    await d.fs.recheck(loc, { destructive: true });
    await mkdir(dirname(to), { recursive: true });
    const staged = `${to}.upload-${crypto.randomUUID()}`;
    try {
      const fh = await open(staged, "wx");
      let received = 0;
      try {
        if (i.body) {
          for await (const chunk of i.body) {
            received += chunk.byteLength;
            if (received > MAX_UPLOAD_BYTES) throw uploadTooLarge();
            await fh.write(chunk);
          }
        }
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw uploadTruncated();
      } finally {
        await fh.close();
      }
      if (i.declared !== undefined && received !== i.declared) throw uploadTruncated();
      await d.fs.recheck(loc, { destructive: true });
      if (replacing) await d.trash([to]);
      else if (await present(to)) throw exists();
      await d.rename(staged, to);
    } finally {
      await rm(staged, { force: true }).catch(() => {});
    }
    return entryOf(d, to, basename(to), loc.realRoot);
  });
}

export function rename(d: WriteDeps, i: { root: string; path: string; name: string }): Promise<Written> {
  return guarded(async () => {
    const loc = await d.fs.locate(i.root, i.path, { destructive: true, mustExist: true });
    if (!validName(i.name)) throw badPath();
    const from = loc.entryPath;
    const to = join(dirname(from), i.name);
    if (fold(to) !== fold(from) && (await present(to))) throw exists();
    await d.fs.recheck(loc, { destructive: true });
    await d.rename(from, to);
    return entryOf(d, to, i.name, loc.realRoot);
  });
}

const copyOpts = { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true, verbatimSymlinks: true } as const;

export function move(
  d: WriteDeps,
  i: { root: string; from: string; to: string; toRoot?: string; onExisting?: "replace" | "keepBoth" },
): Promise<Written> {
  return guarded(async () => {
    const src = await d.fs.locate(i.root, i.from, { destructive: true, mustExist: true });
    const dest = await d.fs.locate(i.toRoot ?? i.root, i.to);
    if (!dest.segments.length) throw exists();
    const from = src.entryPath;
    const to = dest.entryPath;
    const isDir = (await lstat(from)).isDirectory();
    if (isDir && fold(to).startsWith(fold(from) + sep)) throw moveIntoSelf();
    let target = to;
    if (i.onExisting === "keepBoth") {
      target = await freeName(to, isDir);
    } else if (fold(from) !== fold(to) && (await present(to))) {
      if (i.onExisting !== "replace") throw exists();
      if (fold(from).startsWith(fold(to) + sep)) throw moveIntoParent();
      await d.fs.recheck(src, { destructive: true });
      await d.fs.recheck(dest);
      await d.trash([to]);
    }
    await d.fs.recheck(src, { destructive: true });
    await d.fs.recheck(dest);
    try {
      await d.rename(from, target);
    } catch (err) {
      if (errno(err) !== "EXDEV") throw err;
      await cp(from, target, copyOpts);
      await d.fs.recheck(src, { destructive: true });
      await d.trash([from]);
    }
    return entryOf(d, target, basename(target), dest.realRoot);
  });
}

export function copy(d: WriteDeps, i: { root: string; from: string; to: string; toRoot?: string }): Promise<Written> {
  return guarded(async () => {
    const src = await d.fs.locate(i.root, i.from, { destructive: true, mustExist: true });
    const dest = await d.fs.locate(i.toRoot ?? i.root, i.to);
    if (!dest.segments.length) throw exists();
    const from = src.entryPath;
    const isDir = (await lstat(from)).isDirectory();
    if (isDir && fold(dest.entryPath).startsWith(fold(from) + sep)) throw moveIntoSelf("A folder can't be copied into itself.");
    const to = await freeName(dest.entryPath, isDir);
    await d.fs.recheck(src, { destructive: true });
    await d.fs.recheck(dest);
    await cp(from, to, copyOpts);
    return entryOf(d, to, basename(to), dest.realRoot);
  });
}

/** `paths` without duplicates and without paths inside another one (the bin takes the folder with them). */
export function outermost(paths: string[]): string[] {
  const folded = paths.map(fold);
  return paths.filter((_, n) => !folded.some((q, j) => (j < n && q === folded[n]) || folded[n]!.startsWith(q + sep)));
}

async function deletable(d: WriteDeps, root: string, rel: string): Promise<{ path: string; loc?: Located }> {
  try {
    const loc = await d.fs.locate(root, rel, { destructive: true, mustExist: true });
    return { path: loc.entryPath, loc };
  } catch (err) {
    if ((err as AppError).code !== "outsideRoot") throw err;
    const segments = segmentsOf(rel);
    if (!segments.length) throw err;
    const parent = await d.fs.locate(root, segments.slice(0, -1).join("/"), { mustExist: true });
    const path = join(parent.real, segments.at(-1)!);
    if ((await lstat(path).catch(() => null))?.isSymbolicLink()) return { path };
    throw err;
  }
}

export function remove(d: WriteDeps, i: { root: string; paths: string[] }): Promise<{ ok: true }> {
  return guarded(async () => {
    if (!i.paths.length) throw badRequest();
    assertPaths(i.paths);
    if (!d.multiDelete && i.paths.length > 1) throw multiDeleteOff();
    const found = await Promise.all(i.paths.map((p) => deletable(d, i.root, p)));
    for (const f of found) if (f.loc) await d.fs.recheck(f.loc, { destructive: true });
    await d.trash(outermost(found.map((f) => f.path)));
    return { ok: true } as const;
  });
}

const EOLS: Record<Eol, string> = { LF: "\n", CRLF: "\r\n", CR: "\r" };

export interface SaveNewInput {
  text: string;
  encoding?: TextEncodingId;
  eol?: Eol;
  target?: string;
  path?: string;
}

export function saveNew(d: WriteDeps, i: SaveNewInput): Promise<{ path: string; etag: string }> {
  return guarded(async () => {
    const encoding = i.encoding ?? "utf8";
    if (!TEXT_ENCODINGS.includes(encoding)) throw badRequest();
    let target: string;
    if (i.target !== undefined) {
      if (!isAbsolute(i.target)) throw badRequest();
      if (!d.dialog.takeSaveTarget(i.target)) throw notASaveTarget();
      target = resolve(i.target);
    } else {
      if (i.path === undefined || !isAbsolute(i.path)) throw badRequest();
      target = resolve(i.path);
      if (!d.saved.has(fold(target))) throw notASaveTarget();
    }
    d.saved.add(fold(target));
    const st = await stat(target).catch(() => null);
    if (st?.isDirectory()) throw notAFile();
    const text = i.eol && i.eol !== "LF" ? i.text.replace(/\r\n|\r|\n/g, EOLS[i.eol]) : i.text;
    await writeAtomic(d, target, encodeText(text, encoding), st?.mode);
    return { path: target, etag: etagOf(await stat(target)) };
  });
}

export function reveal(d: WriteDeps, i: { root: string; path: string }): Promise<{ ok: true }> {
  return guarded(async () => {
    const loc = await d.fs.locate(i.root, i.path, { mustExist: true, readOut: true });
    d.reveal(loc.real);
    return { ok: true } as const;
  });
}

export function openDefault(d: WriteDeps, i: { root: string; path: string }): Promise<{ ok: true }> {
  return guarded(async () => {
    const loc = await d.fs.locate(i.root, i.path, { mustExist: true, readOut: true });
    d.open(loc.real);
    return { ok: true } as const;
  });
}

/** The real folder of a project path, for a terminal tab (service call, no route). */
export async function resolveCwd(rootId: string, rel: string): Promise<string> {
  const loc = await fsHolder.get().locate(rootId, rel, { mustExist: true, readOut: true });
  const st = await stat(loc.real).catch((err) => {
    throw fsError(err);
  });
  if (!st.isDirectory()) throw notADirectory();
  return loc.real;
}
