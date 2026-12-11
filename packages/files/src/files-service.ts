import { resolve } from "node:path";
import { late } from "@kedalion/core";
import { fold, inside } from "./confine";
import { createRootedFs, type RootEntry, type RootTable, type RootedFs } from "./service";
import type { Batch } from "./topics";
import { createWatchers, type WatcherDeps, type Watchers } from "./watcher";

/** Project roots keep the project id as their root id; hidden roots (`ctx.files.registerRoot`) get `r1`, `r2`, ... */
export interface FilesRoots extends RootTable {
  /** Replaces the project roots (the module re-reads `ctx.stores.projects` before each call). */
  setProjects(projects: { id: string; path: string }[]): void;
}

export function createFilesRoots(): FilesRoots {
  let projects = new Map<string, RootEntry>();
  const hidden = new Map<string, RootEntry>();
  let n = 0;
  return {
    setProjects(list) {
      projects = new Map(list.map((p) => [p.id, { id: p.id, path: p.path }]));
    },
    register(path, wanted) {
      if (wanted) {
        hidden.set(wanted, { id: wanted, path });
        return wanted;
      }
      for (const r of [...projects.values(), ...hidden.values()]) if (fold(r.path) === fold(path)) return r.id;
      const id = `r${++n}`;
      hidden.set(id, { id, path });
      return id;
    },
    get: (id) => projects.get(id) ?? hidden.get(id),
    list: () => [...projects.values(), ...hidden.values()],
    remove(id) {
      projects.delete(id);
      hidden.delete(id);
    },
  };
}

export interface FilesService {
  fs: RootedFs;
  roots: RootTable;
  /** The root that holds the absolute path (the deepest one), if any. */
  rootOfPath(abs: string): { id: string; path: string } | undefined;
  watch: {
    acquire(rootId: string): () => void;
    onBatch(cb: (b: Batch) => void): () => void;
    running(rootId: string): boolean;
    reconcileNow(rootId?: string): Promise<void>;
    noteListed: Watchers["noteListed"];
  };
  stop(): void;
}

export const filesHolder = late<FilesService>("files service");

/** The files service for g21 (git) and g22 (explorer). */
export const getFiles = (): FilesService => filesHolder.get();

export interface FilesServiceDeps extends Omit<WatcherDeps, "fs" | "roots"> {
  roots?: RootTable;
  fs?: RootedFs;
}

export function createFilesService(deps: FilesServiceDeps): { service: FilesService; watchers: Watchers } {
  const roots = deps.roots ?? createFilesRoots();
  const fs = deps.fs ?? createRootedFs({ roots });
  const watchers = createWatchers({ ...deps, fs, roots });
  const service: FilesService = {
    fs,
    roots,
    rootOfPath(abs) {
      const p = resolve(abs);
      let best: RootEntry | undefined;
      for (const r of roots.list()) {
        if (inside(p, resolve(r.path)) && (!best || r.path.length > best.path.length)) best = r;
      }
      return best && { id: best.id, path: best.path };
    },
    watch: {
      acquire: watchers.acquire,
      onBatch: watchers.onBatch,
      running: watchers.running,
      reconcileNow: watchers.reconcileNow,
      noteListed: watchers.noteListed,
    },
    stop: () => watchers.stop(),
  };
  return { service, watchers };
}
