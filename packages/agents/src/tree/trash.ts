import { cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Db } from "@kedalion/core";

export interface TrashEntry {
  id: string;
  account: string;
  title: string | null;
  originalPath: string;
  trashedAt: number;
}

export interface Trash {
  trash(input: { id: string; account: string; path: string; title: string | null }, isRunning: (id: string) => boolean): { ok: true; entry: TrashEntry } | { ok: false; error: string };
  restore(id: string, accountDir: (account: string) => string | undefined): { ok: true } | { ok: false; error: "exists" | "gone" | "noAccount" };
  list(): TrashEntry[];
  empty(): { ok: true; count: number };
  purge(retentionDays: number): number;
}

export const DAY_MS = 24 * 60 * 60 * 1000;

/** An id that is a plain file name: no separators, no `..`. */
export const isSafeId = (id: unknown): id is string => typeof id === "string" && /^[\w][\w.-]*$/.test(id) && !id.includes("..");

interface Row {
  id: string;
  account: string;
  title: string | null;
  original_path: string;
  trashed_at: number;
}

const toEntry = (r: Row): TrashEntry => ({ id: r.id, account: r.account, title: r.title, originalPath: r.original_path, trashedAt: r.trashed_at });

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Moves a file or folder: rename, or copy + delete when rename cannot cross drives. */
export function movePath(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw err;
    cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
    rmSync(from, { recursive: true, force: true });
  }
}

export function createTrash(deps: { db: Db; home: string; now?: () => number }): Trash {
  const { db } = deps;
  const dir = join(deps.home, "agents-trash");
  const now = deps.now ?? Date.now;
  const rows = () => db.all<Row>("SELECT id, account, title, original_path, trashed_at FROM trash ORDER BY trashed_at DESC, id").map(toEntry);
  const wipe = (id: string) => {
    rmSync(join(dir, `${id}.jsonl`), { force: true });
    rmSync(join(dir, id), { recursive: true, force: true });
  };

  return {
    trash(input, isRunning) {
      if (!isSafeId(input.id)) return { ok: false, error: "badId" };
      if (isRunning(input.id)) return { ok: false, error: "running" };
      if (!existsSync(input.path)) return { ok: false, error: "gone" };
      try {
        const companion = join(dirname(input.path), input.id);
        rmSync(join(dir, input.id), { recursive: true, force: true });
        movePath(input.path, join(dir, `${input.id}.jsonl`));
        if (isDir(companion)) movePath(companion, join(dir, input.id));
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
      const entry: TrashEntry = { id: input.id, account: input.account, title: input.title, originalPath: input.path, trashedAt: now() };
      db.run("INSERT OR REPLACE INTO trash (id, account, title, original_path, trashed_at) VALUES (?, ?, ?, ?, ?)", [entry.id, entry.account, entry.title, entry.originalPath, entry.trashedAt]);
      return { ok: true, entry };
    },

    restore(id, accountDir) {
      const row = isSafeId(id) ? db.get<Row>("SELECT id, account, title, original_path, trashed_at FROM trash WHERE id = ?", [id]) : undefined;
      if (!row) return { ok: false, error: "gone" };
      const acc = accountDir(row.account);
      if (!acc || !existsSync(acc)) return { ok: false, error: "noAccount" };
      const stored = join(dir, `${id}.jsonl`);
      if (!existsSync(stored)) return { ok: false, error: "gone" };
      const companion = join(dirname(row.original_path), id);
      const storedCompanion = join(dir, id);
      if (existsSync(row.original_path) || (existsSync(storedCompanion) && existsSync(companion))) return { ok: false, error: "exists" };
      try {
        movePath(stored, row.original_path);
        if (isDir(storedCompanion)) movePath(storedCompanion, companion);
      } catch {
        return { ok: false, error: "gone" };
      }
      db.run("DELETE FROM trash WHERE id = ?", [id]);
      return { ok: true };
    },

    list: rows,

    empty() {
      const all = rows();
      for (const e of all) if (isSafeId(e.id)) wipe(e.id);
      db.run("DELETE FROM trash");
      return { ok: true, count: all.length };
    },

    purge(retentionDays) {
      const t = now();
      let n = 0;
      for (const e of rows()) {
        if (!isSafeId(e.id) || t - e.trashedAt <= retentionDays * DAY_MS) continue;
        try {
          wipe(e.id);
        } catch {
          continue;
        }
        db.run("DELETE FROM trash WHERE id = ?", [e.id]);
        n++;
      }
      return n;
    },
  };
}
