import { randomBytes } from "node:crypto";
import { mkdir, readdir, lstat, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { AppError } from "@kedalion/contract";
import type { Db } from "./ports";

export const MAX_RECORDS = 500;
export const ID_RE = /^[\w-]{1,64}$/;
export const SECRET_MAX = 65_536;

export const badRequest = () => new AppError("invalid", "badRequest", "Invalid request.");
export const recordNotFound = () => new AppError("notfound", "recordNotFound", "Record not found.");

/** Serializes async calls: each starts when the previous one settled (no lost update). */
export function createSerial(): <T>(fn: () => T | Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn);
    tail = run.catch(() => {});
    return run;
  };
}

export function validId(id: unknown): id is string {
  return typeof id === "string" && ID_RE.test(id);
}

/** `reorder(ids)`: the named ids first in that order (unknown ignored), unnamed keep their order after. */
export function reorderIds(current: string[], ids: string[]): string[] {
  const have = new Set(current);
  const named: string[] = [];
  for (const id of ids) if (have.has(id) && !named.includes(id)) named.push(id);
  return [...named, ...current.filter((id) => !named.includes(id))];
}

/** What the client sees of a secret field. */
export const secretView = (value: string | undefined): { hasSecret: boolean } => ({ hasSecret: !!value });

/** Input `""` removes, non-empty sets (max 65,536 chars), absent keeps. */
export function applySecret(current: string | undefined, input: string | undefined): string | undefined {
  if (input === undefined) return current;
  if (input === "") return undefined;
  if (input.length > SECRET_MAX) throw new AppError("invalid", "secretTooLong", "The secret is too long.");
  return input;
}

// --- projects -------------------------------------------------------------------------------

export interface Project {
  id: string;
  path: string;
  name: string;
  position: number;
}

export interface ProjectsOptions {
  db: Db;
  /** True when the folder was picked with the dialog; the pick is consumed. */
  takePickedFolder(path: string): boolean;
  isFolder?(path: string): Promise<boolean>;
  randomId?(): string;
}

export interface ProjectsStore {
  list(): Promise<Project[]>;
  get(id: string): Promise<Project>;
  create(input: { name: string; path: string }): Promise<Project>;
  update(id: string, input: { name?: string; path?: string }): Promise<Project>;
  remove(id: string): Promise<void>;
  reorder(ids: string[]): Promise<Project[]>;
}

const badName = () => new AppError("invalid", "badProjectName", "The name must have 1 to 80 characters.");
const badPath = () => new AppError("invalid", "badProjectPath", "The path must be an existing folder.");
const pickFirst = () => new AppError("invalid", "pickFolderFirst", "Choose the folder with Browse.");

export function createProjectsStore(opts: ProjectsOptions): ProjectsStore {
  const { db } = opts;
  const serial = createSerial();
  const randomId = opts.randomId ?? (() => randomBytes(6).toString("hex"));
  const isFolder =
    opts.isFolder ??
    (async (p: string) => {
      try {
        return (await stat(p)).isDirectory();
      } catch {
        return false;
      }
    });

  const all = () => db.all<Project>("select id, path, name, position from projects order by position, rowid");
  const find = (id: string) => db.get<Project>("select id, path, name, position from projects where id = ?", [id]);
  const cleanName = (name: unknown): string => {
    const n = typeof name === "string" ? name.trim() : "";
    if (n.length < 1 || n.length > 80) throw badName();
    return n;
  };
  async function checkPath(path: unknown): Promise<string> {
    if (typeof path !== "string" || !isAbsolute(path)) throw badPath();
    if (!opts.takePickedFolder(path)) throw pickFirst();
    if (!(await isFolder(path))) throw badPath();
    return path;
  }

  return {
    list: () => serial(() => all()),
    get: (id) =>
      serial(() => {
        const p = find(id);
        if (!p) throw recordNotFound();
        return p;
      }),
    create: (input) =>
      serial(async () => {
        const name = cleanName(input.name);
        const path = await checkPath(input.path);
        if (all().length >= MAX_RECORDS) throw new AppError("invalid", "storeFull", "Too many records.");
        let id = randomId();
        while (find(id)) id = randomId();
        const position = (db.get<{ m: number | null }>("select max(position) as m from projects")?.m ?? -1) + 1;
        db.run("insert into projects (id, path, name, position) values (?, ?, ?, ?)", [id, path, name, position]);
        return { id, path, name, position };
      }),
    update: (id, input) =>
      serial(async () => {
        const cur = find(id);
        if (!cur) throw recordNotFound();
        const name = input.name === undefined ? cur.name : cleanName(input.name);
        const path = input.path === undefined || input.path === cur.path ? cur.path : await checkPath(input.path);
        db.run("update projects set name = ?, path = ? where id = ?", [name, path, id]);
        return { ...cur, name, path };
      }),
    remove: (id) =>
      serial(() => {
        if (!find(id)) throw recordNotFound();
        db.run("delete from projects where id = ?", [id]);
      }),
    reorder: (ids) =>
      serial(() => {
        const order = reorderIds(all().map((p) => p.id), ids);
        db.transaction(() => {
          order.forEach((id, i) => db.run("update projects set position = ? where id = ?", [i, id]));
        });
        return all();
      }),
  };
}

// --- ui_state -------------------------------------------------------------------------------

export const UI_STATE_MAX_KEYS = 50;
export const UI_STATE_MAX_KEY = 100;
export const UI_STATE_MAX_BYTES = 64 * 1024;

export interface UiStateStore {
  get(key: string): { value: Record<string, unknown> | null };
  put(key: string, value: unknown): void;
}

export function createUiState(db: Db): UiStateStore {
  return {
    get(key) {
      if (typeof key !== "string" || key.length === 0 || key.length > UI_STATE_MAX_KEY) throw badRequest();
      const row = db.get<{ value: string }>("select value from ui_state where key = ?", [key]);
      return { value: row ? (JSON.parse(row.value) as Record<string, unknown>) : null };
    },
    put(key, value) {
      if (typeof key !== "string" || key.length === 0 || key.length > UI_STATE_MAX_KEY) throw badRequest();
      if (value === null || typeof value !== "object" || Array.isArray(value)) throw badRequest();
      const json = JSON.stringify(value);
      if (Buffer.byteLength(json) > UI_STATE_MAX_BYTES) throw badRequest();
      const exists = db.get("select 1 as x from ui_state where key = ?", [key]);
      if (!exists) {
        const n = db.get<{ n: number }>("select count(*) as n from ui_state")?.n ?? 0;
        if (n >= UI_STATE_MAX_KEYS) throw badRequest();
      }
      db.run("insert into ui_state (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, json]);
    },
  };
}

// --- file dialog ----------------------------------------------------------------------------

export const DIALOG_MAX_ENTRIES = 5000;
export const DIALOG_STAT_BATCH = 200;
export const PICK_TTL_MS = 10 * 60_000;
export const PICK_MAX = 20;
export const RECENTS_MAX = 10;
export const PINNED_MAX = 50;
export const DRIVE_TIMEOUT_MS = 500;

export interface DialogEntry {
  name: string;
  kind: "dir" | "file" | "link";
  size: number;
  mtime: number;
  hidden?: true;
}

export interface DialogOptions {
  db: Db;
  home: string;
  platform?: NodeJS.Platform;
  now?: () => number;
  driveTimeoutMs?: number;
}

export interface Dialog {
  places(purpose?: string, start?: string): Promise<{
    start: string;
    drives: string[];
    places: { id: string; name: string; path: string }[];
    recents: string[];
    pinned: string[];
  }>;
  list(path: string): Promise<{ path: string; parent: string | null; entries: DialogEntry[]; truncated: boolean }>;
  stat(path: string): Promise<{ exists: boolean; kind?: "dir" | "file" }>;
  mkdir(parent: string, name: string): Promise<{ path: string }>;
  /** Adds or removes a folder in the dialog's pinned places. */
  pin(path: string, pinned: boolean): void;
  commit(mode: "open" | "save" | "folder", path: string, purpose?: string): void;
  /** One-shot picks: the first route that takes a path consumes it. */
  takeOpened(path: string): boolean;
  takeSaveTarget(path: string): boolean;
}

const BAD_NAME = /[/\\:*?"<>|\u0000-\u001f]/;

function fsError(e: unknown): AppError {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ENOTDIR") return new AppError("notfound", "notFound", "Not found.");
  if (code === "EACCES" || code === "EPERM") return new AppError("forbidden", "forbidden", "Access denied.");
  return e instanceof AppError ? e : new AppError("internal", "internal", e instanceof Error ? e.message : String(e));
}

export function createDialog(opts: DialogOptions): Dialog {
  const { db, home } = opts;
  const platform = opts.platform ?? process.platform;
  const now = opts.now ?? Date.now;
  const opened = new Map<string, number>();
  const saveTargets = new Map<string, number>();

  const needAbsolute = (p: unknown): string => {
    if (typeof p !== "string" || !isAbsolute(p)) throw new AppError("invalid", "badPath", "Invalid path.");
    return p;
  };
  const isDir = async (p: string) => {
    try {
      return (await stat(p)).isDirectory();
    } catch {
      return false;
    }
  };
  const kv = (key: string) => db.get<{ value: string }>("select value from file_dialog where key = ?", [key])?.value;
  const setKv = (key: string, value: string) =>
    db.run("insert into file_dialog (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, value]);
  const recents = (): string[] => {
    try {
      const v = JSON.parse(kv("recents") ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
    } catch {
      return [];
    }
  };
  const pinnedList = (): string[] => {
    try {
      const v = JSON.parse(kv("pinned") ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  const remember = (map: Map<string, number>, path: string) => {
    map.delete(path);
    map.set(path, now() + PICK_TTL_MS);
    while (map.size > PICK_MAX) map.delete(map.keys().next().value as string);
  };
  const take = (map: Map<string, number>, path: string): boolean => {
    const exp = map.get(path);
    if (exp === undefined) return false;
    map.delete(path);
    return exp > now();
  };

  async function drives(): Promise<string[]> {
    if (platform !== "win32") return ["/"];
    const timeout = opts.driveTimeoutMs ?? DRIVE_TIMEOUT_MS;
    const probes = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map(async (l) => {
      const root = `${l}:\\`;
      const ok = await Promise.race([
        stat(root).then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((r) => setTimeout(() => r(false), timeout)),
      ]);
      return ok ? root : undefined;
    });
    return (await Promise.all(probes)).filter((d): d is string => d !== undefined);
  }

  return {
    async places(purpose, startPath) {
      let start = home;
      const last = purpose ? kv(`last.${purpose}`) : undefined;
      if (startPath && isAbsolute(startPath) && (await isDir(startPath))) start = startPath;
      else if (last && (await isDir(last))) start = last;
      const places: { id: string; name: string; path: string }[] = [{ id: "home", name: "Home", path: home }];
      for (const [id, name] of [
        ["desktop", "Desktop"],
        ["documents", "Documents"],
        ["downloads", "Downloads"],
      ] as const) {
        const p = join(home, name);
        if (await isDir(p)) places.push({ id, name, path: p });
      }
      return { start, drives: await drives(), places, recents: recents(), pinned: pinnedList() };
    },
    async list(path) {
      needAbsolute(path);
      try {
        const names = (await readdir(path, { withFileTypes: true })).sort((a, b) => {
          const d = Number(b.isDirectory()) - Number(a.isDirectory());
          return d || a.name.localeCompare(b.name);
        });
        const truncated = names.length > DIALOG_MAX_ENTRIES;
        const shown = names.slice(0, DIALOG_MAX_ENTRIES);
        const entries: DialogEntry[] = [];
        for (let i = 0; i < shown.length; i += DIALOG_STAT_BATCH) {
          const batch = await Promise.all(
            shown.slice(i, i + DIALOG_STAT_BATCH).map(async (d): Promise<DialogEntry> => {
              const kind = d.isSymbolicLink() ? "link" : d.isDirectory() ? "dir" : "file";
              let size = 0;
              let mtime = 0;
              try {
                const s = await lstat(join(path, d.name));
                size = kind === "dir" ? 0 : s.size;
                mtime = s.mtimeMs;
              } catch {
                // an entry that vanished or is unreadable is listed without metadata
              }
              const e: DialogEntry = { name: d.name, kind, size, mtime };
              if (d.name.startsWith(".")) e.hidden = true;
              return e;
            }),
          );
          entries.push(...batch);
        }
        const parent = dirname(path);
        return { path, parent: parent === path ? null : parent, entries, truncated };
      } catch (e) {
        throw fsError(e);
      }
    },
    async stat(path) {
      needAbsolute(path);
      try {
        const s = await stat(path);
        return { exists: true, kind: s.isDirectory() ? "dir" : "file" };
      } catch {
        return { exists: false };
      }
    },
    async mkdir(parent, name) {
      needAbsolute(parent);
      const n = typeof name === "string" ? name.trim() : "";
      if (n === "" || n === "." || n === ".." || BAD_NAME.test(n)) throw new AppError("invalid", "badName", "Invalid folder name.");
      const path = join(parent, n);
      try {
        await mkdir(path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") {
          throw new AppError("invalid", "folderExists", "A folder with this name already exists.");
        }
        throw fsError(e);
      }
      return { path };
    },
    pin(path, pinned) {
      needAbsolute(path);
      const rest = pinnedList().filter((p) => p !== path);
      setKv("pinned", JSON.stringify((pinned ? [...rest, path] : rest).slice(-PINNED_MAX)));
    },
    commit(mode, path, purpose) {
      needAbsolute(path);
      if (purpose !== undefined && (typeof purpose !== "string" || purpose.length > 80)) throw badRequest();
      remember(mode === "save" ? saveTargets : opened, path);
      const folder = mode === "folder" ? path : dirname(path);
      if (purpose) setKv(`last.${purpose}`, folder);
      setKv("recents", JSON.stringify([folder, ...recents().filter((r) => r !== folder)].slice(0, RECENTS_MAX)));
    },
    takeOpened: (path) => take(opened, path),
    takeSaveTarget: (path) => take(saveTargets, path),
  };
}
