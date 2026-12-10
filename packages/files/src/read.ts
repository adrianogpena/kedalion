import { createHash } from "node:crypto";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { AppError } from "@kedalion/contract";
import { globMatch } from "@kedalion/platform/glob";
import { openReadOnly } from "@kedalion/platform/sqlite";
import { fsError, ignoreCase, notAFile, notADir, notSqlite, notText, ownerWritable } from "./confine";
import { decodeText, detectEncoding, detectEol, encodingByBom, isBinary, type Eol, type TextEncodingId } from "./encoding";
import type { FsEntry, Located, RootedFs } from "./service";

export const MAX_READ_BYTES = 5_000_000;
export const MAX_TAIL_BYTES = 20_000_000;
export const DEFAULT_TAIL_BYTES = 1_000_000;
export const SQLITE_PAGE = 200;

export const LIST_SORTS = ["default", "mixed", "filesFirst", "type", "modified"] as const;
export type ListSort = (typeof LIST_SORTS)[number];

export const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const extOf = (name: string) => {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
};

/** Orders the entries of one folder; links to folders count as folders. */
export function sortEntries(entries: FsEntry[], sort: ListSort): void {
  const isDir = (e: FsEntry) => e.kind === "dir" || e.target === "dir";
  const byName = (a: FsEntry, b: FsEntry) => collator.compare(a.name, b.name);
  const dirsFirst = (a: FsEntry, b: FsEntry) => Number(isDir(b)) - Number(isDir(a));
  switch (sort) {
    case "mixed":
      entries.sort(byName);
      break;
    case "filesFirst":
      entries.sort((a, b) => -dirsFirst(a, b) || byName(a, b));
      break;
    case "type":
      entries.sort((a, b) => dirsFirst(a, b) || (isDir(a) ? 0 : collator.compare(extOf(a.name), extOf(b.name))) || byName(a, b));
      break;
    case "modified":
      entries.sort((a, b) => dirsFirst(a, b) || b.mtime - a.mtime || byName(a, b));
      break;
    default:
      entries.sort((a, b) => dirsFirst(a, b) || byName(a, b));
  }
}

/** `<mtimeMs>-<size>`, the write token. */
export const etagOf = (st: { mtimeMs: number; size: number }) => `${st.mtimeMs}-${st.size}`;

/** `len` bytes of `file` from `start` (fewer at the end of the file). */
export async function readBytes(file: string, start: number, len: number): Promise<Uint8Array> {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(Math.max(0, len));
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
  } finally {
    await fh.close();
  }
}

const readLoc = (fs: RootedFs, root: string, path: string) => fs.locate(root, path, { mustExist: true, readOut: true });

async function fileOf(loc: Located) {
  const st = await stat(loc.real).catch((err) => {
    throw fsError(err);
  });
  if (st.isDirectory()) throw notAFile();
  return st;
}

export interface ListOpts {
  exclude?: string[];
  all?: boolean;
  sort?: ListSort;
}

export async function list(fs: RootedFs, root: string, path: string, opts: ListOpts = {}): Promise<{ entries: FsEntry[] }> {
  const loc = await readLoc(fs, root, path);
  if (!(await stat(loc.real)).isDirectory()) throw notADir();
  const names = await readdir(loc.real);
  let entries = (await Promise.all(names.map((name) => fs.describe(join(loc.real, name), name, loc.realRoot)))).filter(
    (e): e is FsEntry => e !== null,
  );
  const exclude = opts.exclude ?? [];
  if (exclude.length) {
    const prefix = loc.segments.length ? `${loc.segments.join("/")}/` : "";
    const hit = (e: FsEntry) => exclude.some((g) => globMatch(g, prefix + e.name, { ignoreCase }));
    if (opts.all) for (const e of entries) hit(e) && (e.excluded = true);
    else entries = entries.filter((e) => !hit(e));
  }
  sortEntries(entries, opts.sort ?? "default");
  return { entries };
}

export async function statEntry(fs: RootedFs, root: string, path: string): Promise<FsEntry & { etag: string }> {
  const loc = await readLoc(fs, root, path);
  const st = await stat(loc.real);
  return { ...loc.entry!, etag: etagOf(st) };
}

export type ReadResult =
  | { binary: true; size: number; mtime: number }
  | {
      text: string;
      encoding: TextEncodingId;
      eol: Eol;
      etag: string;
      hash: string;
      size: number;
      mtime: number;
      truncated: boolean;
      readOnly?: true;
    };

export async function read(fs: RootedFs, root: string, path: string): Promise<ReadResult> {
  const loc = await readLoc(fs, root, path);
  const st = await fileOf(loc);
  const bytes = await readBytes(loc.real, 0, Math.min(st.size, MAX_READ_BYTES));
  const mtime = Math.round(st.mtimeMs);
  if (!encodingByBom(bytes) && isBinary(bytes)) return { binary: true, size: st.size, mtime };
  const truncated = st.size > MAX_READ_BYTES;
  const encoding = detectEncoding(bytes, truncated);
  const text = decodeText(bytes, encoding, truncated);
  const readOnly = loc.external || loc.entry?.readOnly || loc.entry?.external || !ownerWritable(st.mode);
  return {
    text,
    encoding,
    eol: detectEol(text),
    etag: etagOf(st),
    hash: createHash("sha256").update(bytes).digest("hex"),
    size: st.size,
    mtime,
    truncated,
    ...(readOnly ? { readOnly: true as const } : {}),
  };
}

export interface TailChunk {
  from: number;
  to: number;
  size: number;
  mtime: number;
  text: string;
  partial?: string;
  reset?: true;
}

export async function tail(fs: RootedFs, root: string, path: string, opts: { from?: number; max?: number } = {}): Promise<TailChunk> {
  const window = Math.min(Math.max(opts.max ?? DEFAULT_TAIL_BYTES, 1), MAX_TAIL_BYTES);
  const loc = await readLoc(fs, root, path);
  const st = await fileOf(loc);
  const { size } = st;
  const mtime = Math.round(st.mtimeMs);
  if (opts.from !== undefined && opts.from > size) return { reset: true, from: size, to: size, size, mtime, text: "" };
  let start = opts.from ?? Math.max(0, size - window);
  let bytes = await readBytes(loc.real, start, Math.min(size, start + window) - start);
  if (isBinary(bytes)) throw notText();
  if (opts.from === undefined && start > 0) {
    const cut = bytes.indexOf(10);
    if (cut >= 0) {
      start += cut + 1;
      bytes = bytes.subarray(cut + 1);
    }
  }
  const reachesEof = start + bytes.length >= size;
  const lastNl = bytes.lastIndexOf(10);
  const decoder = new TextDecoder();
  const chunk: TailChunk = { from: start, to: start, size, mtime, text: "" };
  if (lastNl < 0 && bytes.length >= window) {
    chunk.to = start + bytes.length;
    chunk.text = decoder.decode(bytes);
  } else {
    chunk.to = start + lastNl + 1;
    chunk.text = decoder.decode(bytes.subarray(0, lastNl + 1));
    if (reachesEof && lastNl + 1 < bytes.length) chunk.partial = decoder.decode(bytes.subarray(lastNl + 1));
  }
  return chunk;
}

export interface SqliteContent {
  tables: { name: string; view: boolean }[];
  table: string | null;
  columns: string[];
  rows: (string | number | null)[][];
  total: number;
  offset: number;
}

const cell = (v: unknown): string | number | null => {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" || typeof v === "string") return v;
  if (typeof v === "bigint") return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
  if (v instanceof Uint8Array) return `<blob ${v.length} bytes>`;
  return String(v);
};

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export async function sqlite(fs: RootedFs, root: string, path: string, opts: { table?: string; offset?: number } = {}): Promise<SqliteContent> {
  const loc = await readLoc(fs, root, path);
  await fileOf(loc);
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  let db;
  try {
    db = openReadOnly(loc.real);
    const tables = db
      .all<{ name: string; type: string }>("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .map((t) => ({ name: t.name, view: t.type === "view" }));
    const chosen = tables.find((t) => t.name === opts.table) ?? tables[0];
    if (!chosen) return { tables, table: null, columns: [], rows: [], total: 0, offset: 0 };
    const target = quote(chosen.name);
    const total = Number(db.get<{ n: unknown }>(`SELECT count(*) AS n FROM ${target}`)?.n ?? 0);
    const columns = db.all<{ name: string }>(`SELECT name FROM pragma_table_info(?)`, [chosen.name]).map((c) => c.name);
    const rows = db
      .all<Record<string, unknown>>(`SELECT * FROM ${target} LIMIT ${SQLITE_PAGE} OFFSET ${offset}`)
      .map((row) => columns.map((c) => cell(row[c])));
    return { tables, table: chosen.name, columns, rows, total, offset };
  } catch (err) {
    if (err instanceof AppError) throw err;
    const code = (err as { code?: string })?.code;
    if (code === "SQLITE_NOTADB" || code?.startsWith("SQLITE_CORRUPT")) throw notSqlite();
    throw fsError(err);
  } finally {
    db?.close();
  }
}
