import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, extname, join, sep } from "node:path";
import { AppError } from "@kedalion/contract";

export const MAX_PATHS = 1000;

export const rootNotFound = () => new AppError("notfound", "rootNotFound", "This folder is no longer registered or no longer exists.");
export const fileNotFound = () => new AppError("notfound", "fileNotFound", "File or folder not found.");
export const outsideRoot = () => new AppError("forbidden", "outsideRoot", "This path leads outside the project folder.");
export const fileReadOnly = () => new AppError("forbidden", "fileReadOnly", "The file is read-only.");
export const badPath = () => new AppError("invalid", "badPath", "This path is not valid.");
export const badRequest = () => new AppError("invalid", "badRequest", "Invalid request.");
export const exists = () => new AppError("invalid", "exists", "A file or folder with this name already exists.");
export const notADir = () => new AppError("invalid", "notADir", "This is not a folder.");
export const notAFile = () => new AppError("invalid", "notAFile", "This is not a file.");
export const fileTooLarge = () => new AppError("invalid", "fileTooLarge", "The file is too large to show.");
export const notText = () => new AppError("invalid", "notText", "This file is not a text file.");
export const notSqlite = () => new AppError("invalid", "notSqlite", "The file is not a readable SQLite database.");

const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i;
const WIN_RESERVED = /[<>"|?*\u0000-\u001f]/;

/** True when `segment` cannot be one name in a path (see explorer.md Confinement). */
function badSegment(segment: string): boolean {
  if (segment === ".." || segment.includes(":") || segment.includes("\0") || /[. ]$/.test(segment)) return true;
  if (DEVICE.test(segment.split(".")[0]!.trimEnd())) return true;
  return process.platform === "win32" && WIN_RESERVED.test(segment);
}

/** The segments of a client path: relative, split on `/` and `\`, `.` and empty segments dropped; else `badPath`. */
export function segmentsOf(rel: unknown): string[] {
  if (typeof rel !== "string" || rel.includes("\0") || /^[\\/]/.test(rel) || /^[a-zA-Z]:/.test(rel)) throw badPath();
  const segments = rel.split(/[\\/]/).filter((s) => s !== "" && s !== ".");
  if (segments.some(badSegment)) throw badPath();
  return segments;
}

/** A valid file name: exactly one segment, no separators. */
export const validName = (name: unknown): name is string => {
  if (typeof name !== "string" || /[\\/]/.test(name)) return false;
  try {
    return segmentsOf(name).length === 1;
  } catch {
    return false;
  }
};

/** At most 1000 paths per request. */
export function assertPaths(paths: readonly unknown[]): void {
  if (paths.length > MAX_PATHS) throw badRequest();
}

export const fold = process.platform === "win32" || process.platform === "darwin" ? (p: string) => p.toLowerCase() : (p: string) => p;
export const ignoreCase = process.platform === "win32" || process.platform === "darwin";

/** True when the real path `path` is `realRoot` or below it. */
export function inside(path: string, realRoot: string): boolean {
  const p = fold(path);
  const base = fold(realRoot);
  return p === base || p.startsWith(base.endsWith(sep) ? base : base + sep);
}

export const errno = (err: unknown) => (err as NodeJS.ErrnoException | undefined)?.code;
export const isMissing = (err: unknown) => errno(err) === "ENOENT" || errno(err) === "ENOTDIR";
export const present = (path: string) => lstat(path).then(() => true, () => false);

/**
 * `realRoot` joined with `segments`, every existing link followed: the realpath of the nearest existing
 * ancestor plus the segments below it. A dangling link is refused (`outsideRoot`).
 */
export async function realOf(realRoot: string, segments: string[], mustExist: boolean): Promise<string> {
  for (let n = segments.length; n > 0; n--) {
    const p = join(realRoot, ...segments.slice(0, n));
    try {
      return join(await realpath(p), ...segments.slice(n));
    } catch (err) {
      if (errno(err) === "ELOOP") throw outsideRoot();
      if (!isMissing(err)) throw err;
      if (await present(p)) throw outsideRoot();
      if (mustExist) throw fileNotFound();
    }
  }
  return join(realRoot, ...segments);
}

/** The owner may write the file; on Windows false means the read-only attribute is set. */
export const ownerWritable = (mode: number) => (mode & 0o200) !== 0;

/** Node fs errors as the AppErrors the UI translates; anything else unchanged. */
export function fsError(err: unknown): unknown {
  if (err instanceof AppError) return err;
  switch (errno(err)) {
    case "ENOENT":
      return fileNotFound();
    case "EEXIST":
    case "ENOTEMPTY":
      return exists();
    case "ENOTDIR":
      return notADir();
    case "EISDIR":
      return notAFile();
    case "EXDEV":
      return new AppError("invalid", "crossDevice", "Can't move between drives.");
    case "EACCES":
    case "EPERM":
    case "EBUSY":
      return new AppError("forbidden", "accessDenied", "Access denied, or the file is in use.");
  }
  return err;
}

/** `wanted`, or the first free `name copy.ext`, `name copy 2.ext`, ... next to it. */
export async function freeName(wanted: string, isDir: boolean): Promise<string> {
  const ext = isDir ? "" : extname(wanted);
  const stem = basename(wanted, ext);
  let to = wanted;
  for (let n = 1; await present(to); n++) to = join(dirname(wanted), `${stem} copy${n > 1 ? ` ${n}` : ""}${ext}`);
  return to;
}
