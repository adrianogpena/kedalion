import { lstat, mkdtemp, readdir, readlink, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { AppError } from "@kedalion/contract";
import { inside } from "./confine";
import type { SevenZipJob, SevenZipResult } from "./archive-worker";

export const MAX_ENTRIES = 20_000;
export const MAX_NESTED_TAR_BYTES = 256_000_000;

export interface ArchiveEntry {
  /** `/`-separated path inside the archive. */
  path: string;
  dir: boolean;
  /** Bytes; 0 for folders. */
  size: number;
  /** Epoch ms, or 0 when the archive has none. */
  mtime: number;
  encrypted: boolean;
}

export interface ArchiveListing {
  entries: ArchiveEntry[];
  truncated: boolean;
}

export const archivesUnavailable = () => new AppError("internal", "archivesUnavailable", "Archives are not available.");
export const badArchive = (text = "This file is not a supported archive.") => new AppError("invalid", "badArchive", text);
export const archiveEncrypted = () => new AppError("invalid", "archiveEncrypted", "The archive is encrypted; password-protected archives are not supported.");
export const archiveUnsafe = () => new AppError("invalid", "archiveUnsafe", "The archive has entries that lead outside the target folder.");
export const mixedParents = () => new AppError("invalid", "mixedParents", "All items must be in the same folder.");

export type JobRunner = (job: SevenZipJob) => Promise<SevenZipResult>;

/**
 * `callMain` blocks its thread for the whole run, so every 7z run goes through a fresh Worker. A Worker that cannot
 * start (module missing, Worker error) makes every archive call fail `archivesUnavailable`.
 */
export const runInWorker: JobRunner = (job) =>
  new Promise<SevenZipResult>((done, fail) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./archive-worker", import.meta.url));
    } catch {
      fail(archivesUnavailable());
      return;
    }
    worker.addEventListener("message", (e: MessageEvent<SevenZipResult | { error: string }>) => {
      if ("error" in e.data) fail(archivesUnavailable());
      else done(e.data);
      worker.terminate();
    });
    worker.addEventListener("error", () => {
      fail(archivesUnavailable());
      worker.terminate();
    });
    worker.postMessage(job);
  });

/** Parses `7z l -slt -ba`: blocks of `Key = value` lines; the first key's line may carry progress text before it. */
export function parseListing(lines: string[]): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  let cur: Record<string, string> = {};
  const flush = () => {
    if (cur.Path !== undefined) {
      const mtime = Date.parse(`${(cur.Modified ?? "").slice(0, 19).replace(" ", "T")}Z`);
      entries.push({
        path: cur.Path.replaceAll("\\", "/"),
        dir: cur.Folder === "+" || /^d/i.test(cur.Attributes ?? ""),
        size: Number(cur.Size) || 0,
        mtime: Number.isNaN(mtime) ? 0 : mtime,
        encrypted: cur.Encrypted === "+",
      });
    }
    cur = {};
  };
  for (const raw of lines) {
    const line = raw.includes("Path = ") ? raw.slice(raw.indexOf("Path = ")) : raw;
    if (line.trim() === "") {
      flush();
      continue;
    }
    const i = line.indexOf(" = ");
    if (i > 0) {
      const key = line.slice(0, i);
      if (key === "Path" && cur.Path !== undefined) flush();
      cur[key] = line.slice(i + 3);
    }
  }
  flush();
  return entries;
}

// 7z asks for a password on stdin when it needs one; a dummy one makes it fail instead.
const NO_PASSWORD = "-pkedalion-no-password";
const wrongPassword = (lines: string[]) => lines.some((l) => /wrong password|encrypted|can ?not open encrypted/i.test(l));
const unsafePath = (path: string) => /^([\\/]|[a-zA-Z]:)/.test(path) || path.split(/[\\/]/).includes("..");

export function createArchives(run: JobRunner = runInWorker) {
  async function list(abs: string, extra: string[] = [], max = MAX_ENTRIES): Promise<ArchiveListing> {
    const { out, err, code, capped } = await run({
      args: ["l", "-slt", "-ba", "-bd", ...extra, `/host/${basename(abs)}`],
      mounts: { "/host": dirname(abs) },
      maxPaths: Number.isFinite(max) ? max : undefined,
    });
    const entries = parseListing(out);
    if (entries.length === 0 && (code !== 0 || err.length > 0)) {
      const first = err.find((l) => l.trim());
      throw badArchive(first && !/\/(host|out)\b/.test(first) ? first : undefined);
    }
    return { entries: entries.slice(0, max), truncated: capped === true || entries.length > max };
  }

  /** Lists an archive (7z, rar, zip, tar, gz, xz, bz2, iso, ...), looking inside a lone `.tar` as well. */
  async function listArchive(abs: string): Promise<ArchiveListing> {
    let listing = await list(abs);
    const only = listing.entries.length === 1 ? listing.entries[0]! : undefined;
    if (only && !only.dir && /\.tar$/i.test(only.path) && only.size <= MAX_NESTED_TAR_BYTES) {
      const dir = await mkdtemp(join(tmpdir(), "kedalion-arc-"));
      try {
        const { code } = await run({ args: ["e", "-y", "-bd", "-o/out", `/host/${basename(abs)}`], mounts: { "/host": dirname(abs), "/out": dir } });
        const tar = join(dir, basename(only.path));
        if (code === 0 && (await stat(tar).catch(() => null))) listing = await list(tar);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
    return listing;
  }

  function check(r: SevenZipResult): void {
    const lines = [...r.err, ...r.out];
    if (r.code === 0 && !lines.some((l) => /ERROR|Errors:/.test(l))) return;
    if (wrongPassword(lines)) throw archiveEncrypted();
    if (lines.some((l) => /dangerous (link )?path/i.test(l))) throw archiveUnsafe();
    throw badArchive((lines.find((l) => /ERROR/.test(l))?.trim() ?? r.err.find((l) => l.trim()))?.replace(/\/(host|out)\/?/g, "") ?? "The archive could not be extracted.");
  }

  /** Lists `abs` for extraction: encrypted entries or entry names leading out are refused. */
  async function checkedList(abs: string): Promise<ArchiveEntry[]> {
    const { entries } = await list(abs, [NO_PASSWORD], Infinity).catch((err) => {
      throw wrongPassword([(err as Error).message ?? ""]) ? archiveEncrypted() : err;
    });
    if (entries.some((e) => e.encrypted)) throw archiveEncrypted();
    if (entries.length > MAX_ENTRIES) throw badArchive("The archive has too many entries.");
    if (entries.some((e) => unsafePath(e.path))) throw archiveUnsafe();
    return entries;
  }

  const extract = (archive: string, to: string, mode: "x" | "e" = "x") =>
    run({ args: [mode, "-y", "-bd", NO_PASSWORD, "-o/out", `/host/${basename(archive)}`], mounts: { "/host": dirname(archive), "/out": to } }).then(check);

  /**
   * Extracts `abs` into the existing empty folder `to`. A lone `.tar` inside a gz/xz/bz2 is unpacked in a second step,
   * the tar listing checked again. Encrypted archives and names leading out of `to` are refused.
   */
  async function extractArchive(abs: string, to: string): Promise<void> {
    const entries = await checkedList(abs);
    const only = entries.length === 1 ? entries[0]! : undefined;
    if (only && !only.dir && /\.tar$/i.test(only.path)) {
      const dir = await mkdtemp(join(tmpdir(), "kedalion-arc-"));
      try {
        await extract(abs, dir, "e");
        const tar = join(dir, basename(only.path));
        await checkedList(tar);
        await extract(tar, to);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      return;
    }
    await extract(abs, to);
  }

  /** Writes the archive `file` (zip or 7z) of the entries `names` of the folder `dir`; links are stored as links. */
  async function compressArchive(dir: string, names: string[], file: string, format: "zip" | "7z"): Promise<void> {
    const r = await run({
      args: ["a", `-t${format}`, "-snl", "-bd", "-y", `/out/${basename(file)}`, "--", ...names],
      mounts: { "/host": dir, "/out": dirname(file) },
      cwd: "/host",
    });
    if (r.code !== 0) throw new AppError("invalid", "compressFailed", r.err.find((l) => l.trim()) ?? "The archive could not be written.");
  }

  return { list, listArchive, extractArchive, compressArchive };
}

export type Archives = ReturnType<typeof createArchives>;

/** True when a link below `dir` leads outside the real folder `dir` (or cannot be resolved). */
export async function linksOut(dir: string): Promise<boolean> {
  const base = await realpath(dir);
  async function walk(folder: string): Promise<boolean> {
    for (const name of await readdir(folder)) {
      const p = join(folder, name);
      const st = await lstat(p);
      if (st.isSymbolicLink()) {
        const target = await realpath(p).catch(async () => resolve(dirname(p), await readlink(p)));
        if (!inside(target, base)) return true;
      } else if (st.isDirectory() && (await walk(p))) return true;
    }
    return false;
  }
  return walk(base);
}
