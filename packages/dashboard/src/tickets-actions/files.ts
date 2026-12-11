import { mkdir, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { AppError } from "@kedalion/contract";
import { getFiles } from "@kedalion/files";
import { read } from "@kedalion/files/read";
import { create, write, writeHolder } from "@kedalion/files/write";
import { dashboardInvalid } from "../base/errors";
import type { SourceCtx } from "../types";

export const TICKETS_ROOT_ID = "kedalion-tickets";
export const MAX_TEXT = 200_000;
export const SAFE_KEY = /^[A-Za-z0-9_-]+$/;

export interface FileState {
  text: string;
  exists: boolean;
  etag?: string;
  hash?: string;
  /** Root id of the file: an Explorer project id or `kedalion-tickets`. */
  project: string;
  /** Path inside that root, forward slashes. */
  path: string;
}

export interface Expected {
  etag: string;
  hash: string;
}

/** A folder inside a files-service root: `dir` is its path relative to the root ("" for the root itself). */
export interface Target {
  root: string;
  dir: string;
}

const joinRel = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);

/** The root of `config.notesFolder` (it must lie inside an Explorer project) or the tickets root; undefined when there is neither. A write creates and registers the tickets root. */
export async function targetOf(config: { notesFolder?: unknown } | null | undefined, ctx: SourceCtx, forWrite: boolean): Promise<Target | undefined> {
  const folder = typeof config?.notesFolder === "string" ? config.notesFolder.trim() : "";
  if (folder) {
    const files = getFiles();
    const root = files.rootOfPath(folder);
    const projects = await ctx.projectRoots();
    if (!root || !projects.some((p) => p.id === root.id)) throw dashboardInvalid("The notes folder is not inside an Explorer project.");
    const rel = relative(resolve(root.path), resolve(folder));
    if (rel.startsWith("..") || isAbsolute(rel)) throw dashboardInvalid("The notes folder is not inside an Explorer project.");
    return { root: root.id, dir: rel.split(sep).filter(Boolean).join("/") };
  }
  const path = ctx.ticketsRoot;
  if (!path) return undefined;
  if (forWrite) await mkdir(path, { recursive: true });
  else if (!(await stat(path).then((s) => s.isDirectory(), () => false))) return undefined;
  if (getFiles().roots.get(TICKETS_ROOT_ID)?.path !== path) ctx.mctx.ctx.files.registerRoot(path, TICKETS_ROOT_ID);
  return { root: TICKETS_ROOT_ID, dir: "" };
}

export const fileRel = (t: Target, ...parts: string[]): string => joinRel(t.dir, parts.join("/"));

const codeOf = (e: unknown): string | undefined => (e instanceof AppError ? e.code : undefined);

export interface Texts {
  link: string;
  read: string;
  save: string;
}
export const NOTE_TEXTS: Texts = {
  link: "The notes file links outside the Explorer projects.",
  read: "The notes file could not be read.",
  save: "The notes file could not be saved.",
};
export const QUERY_TEXTS: Texts = {
  link: "The file links outside the Explorer projects.",
  read: "The file could not be read.",
  save: "The file could not be saved.",
};

/** The file's text and tokens; undefined when it does not exist. */
export async function readText(t: Target, rel: string, texts: Texts): Promise<{ text: string; etag: string; hash: string } | undefined> {
  try {
    const fs = getFiles().fs;
    await fs.locate(t.root, rel);
    const r = await read(fs, t.root, rel);
    if ("binary" in r || r.truncated) throw dashboardInvalid(texts.read);
    return { text: r.text, etag: r.etag, hash: r.hash };
  } catch (e) {
    const code = codeOf(e);
    if (code === "fileNotFound") return undefined;
    if (code === "outsideRoot") throw dashboardInvalid(texts.link);
    if (code === "dashboardInvalid") throw e;
    throw dashboardInvalid(texts.read);
  }
}

/** Writes the text (creating the file and its folders); a mismatch of `expected` throws the files `fileChanged` error. */
export async function writeText(t: Target, rel: string, text: string, expected: Expected | undefined, texts: Texts): Promise<void> {
  const d = writeHolder.get();
  try {
    try {
      await write(d, { root: t.root, path: rel, text, expected });
    } catch (e) {
      if (expected || codeOf(e) !== "fileNotFound") throw e;
      await create(d, { root: t.root, path: rel, kind: "file", text });
    }
  } catch (e) {
    const code = codeOf(e);
    if (code === "fileChanged") throw e;
    if (code === "outsideRoot") throw dashboardInvalid(texts.link);
    throw dashboardInvalid(texts.save);
  }
}

export function stateOf(t: Target, rel: string, text: string, found: { etag: string; hash: string } | undefined): FileState {
  return { text, exists: !!found, ...(found ? { etag: found.etag, hash: found.hash } : {}), project: t.root, path: rel };
}

export function expectedOf(v: unknown): Expected | undefined {
  const o = v as { etag?: unknown; hash?: unknown } | null | undefined;
  return o && typeof o.etag === "string" && typeof o.hash === "string" ? { etag: o.etag, hash: o.hash } : undefined;
}
