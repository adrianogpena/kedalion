import { statSync } from "node:fs";
import type { Db } from "@kedalion/core";

export interface AgentsProjects {
  list(): { key: string; path: string; name: string; position: number }[];
  add(path: string): Promise<{ ok: true } | { ok: false; error: "badProjectPath" }>;
  remove(key: string): boolean;
  suggestions(): Promise<{ path: string; name: string }[]>;
  /** Reloads the core project names `list()` uses (also done by `add` and `suggestions`). */
  refresh(): Promise<void>;
}

const slash = (p: string) => p.trim().replace(/\\/g, "/").replace(/\/+$/, "");

/** Key of a project: path slash-normalised, trailing slash removed, lower-cased on Windows only. */
export const projectKeyOfPath = (p: string): string => (process.platform === "win32" ? slash(p).toLowerCase() : slash(p));

const lastSegment = (p: string) => slash(p).split("/").pop() || p;

const isFolder = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

interface Row {
  path: string;
  position: number;
  hidden: number;
}

export function createAgentsProjects(deps: { db: Db; coreProjects(): Promise<{ name: string; path: string }[]> }): AgentsProjects {
  const { db } = deps;
  let names = new Map<string, string>();
  const rows = () => db.all<Row>("SELECT path, position, hidden FROM agents_project ORDER BY position, path");
  const refresh = async () => {
    const core = await deps.coreProjects().catch(() => []);
    names = new Map(core.map((p) => [projectKeyOfPath(p.path), p.name]));
    return core;
  };
  return {
    refresh: async () => void (await refresh()),
    list: () =>
      rows()
        .filter((r) => !r.hidden)
        .map((r) => {
          const key = projectKeyOfPath(r.path);
          return { key, path: r.path, name: names.get(key) ?? lastSegment(r.path), position: r.position };
        }),
    async add(path) {
      const p = slash(typeof path === "string" ? path : "");
      if (!p || !isFolder(p)) return { ok: false, error: "badProjectPath" };
      const key = projectKeyOfPath(p);
      const all = rows();
      const existing = all.find((r) => projectKeyOfPath(r.path) === key);
      if (existing) {
        if (existing.hidden) db.run("UPDATE agents_project SET hidden = 0 WHERE path = ?", [existing.path]);
      } else {
        const next = all.reduce((m, r) => Math.max(m, r.position), -1) + 1;
        db.run("INSERT INTO agents_project (path, position, hidden) VALUES (?, ?, 0)", [p, next]);
      }
      await refresh();
      return { ok: true };
    },
    remove(key) {
      const row = rows().find((r) => projectKeyOfPath(r.path) === key);
      if (!row || row.hidden) return false;
      db.run("UPDATE agents_project SET hidden = 1 WHERE path = ?", [row.path]);
      return true;
    },
    async suggestions() {
      const core = await refresh();
      const shown = new Set(rows().filter((r) => !r.hidden).map((r) => projectKeyOfPath(r.path)));
      return core.filter((p) => !shown.has(projectKeyOfPath(p.path))).map((p) => ({ path: p.path, name: p.name }));
    },
  };
}
