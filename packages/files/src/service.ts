import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { isHidden } from "@kedalion/platform/hidden";
import { badPath, fileNotFound, inside, outsideRoot, realOf, rootNotFound, segmentsOf } from "./confine";

export * from "./confine";

export interface RootEntry {
  id: string;
  path: string;
}

/** The registered roots: projects (from `ctx.stores.projects`) and hidden roots (`ctx.files.registerRoot`). */
export interface RootTable {
  register(path: string, id?: string): string;
  get(id: string): RootEntry | undefined;
  list(): RootEntry[];
  remove(id: string): void;
}

export interface FsEntry {
  name: string;
  kind: "file" | "dir" | "link";
  /** Bytes; 0 for folders. */
  size: number;
  /** Epoch ms, rounded. */
  mtime: number;
  /** A link whose target is missing. */
  outside?: true;
  /** What a live link points to. */
  target?: "file" | "dir";
  /** A live link whose target is outside the root: readable, never written through. */
  external?: true;
  /** Lives below an external link: readable, not writable. */
  readOnly?: true;
  /** Matches an exclude glob; set only when the list asked for all entries. */
  excluded?: true;
  /** Windows hidden or system attribute. */
  hidden?: true;
}

export interface LocateOpts {
  /** Refuse (`fileNotFound`) when the path does not exist. */
  mustExist?: boolean;
  /** An operation on the entry itself (rename, delete, move): acts on a link, never its target; only the parent must be inside the root. */
  destructive?: boolean;
  /** A read: may follow a live link out of the root (`external`). Without it, a path leading outside is `outsideRoot`. */
  readOut?: boolean;
}

export interface Located {
  root: RootEntry;
  realRoot: string;
  segments: string[];
  /** The real root joined with the segments, links not followed. */
  abs: string;
  /** `abs` with every link followed. */
  real: string;
  /** The entry itself in its real parent folder (a link stays a link); the real root for no segments. */
  entryPath: string;
  /** `real` is outside the real root. */
  external: boolean;
  /** The entry as `list` shows it; undefined when it does not exist. */
  entry?: FsEntry;
}

export interface RootedFs {
  roots: RootTable;
  now(): number;
  locate(rootId: unknown, rel: unknown, opts?: LocateOpts): Promise<Located>;
  /** Resolves again immediately before a destructive call; refuses when a link swapped in leads outside the root. */
  recheck(loc: Located, opts?: { destructive?: boolean }): Promise<void>;
  describe(path: string, name: string, realRoot: string): Promise<FsEntry | null>;
}

export interface RootedFsDeps {
  roots: RootTable;
  platform?: { isHidden(path: string): boolean };
  now?(): number;
}

/** An in-memory root table; ids are `r1`, `r2`, ...; registering the same path twice returns the same id. */
export function createRootTable(): RootTable {
  const map = new Map<string, RootEntry>();
  let n = 0;
  return {
    register(path, wanted) {
      if (wanted) {
        map.set(wanted, { id: wanted, path });
        return wanted;
      }
      for (const r of map.values()) if (r.path === path) return r.id;
      const id = `r${++n}`;
      map.set(id, { id, path });
      return id;
    },
    get: (id) => map.get(id),
    list: () => [...map.values()],
    remove: (id) => void map.delete(id),
  };
}

export function createRootedFs(deps: RootedFsDeps): RootedFs {
  const hidden = deps.platform?.isHidden ?? isHidden;
  const now = deps.now ?? Date.now;

  async function describe(path: string, name: string, realRoot: string): Promise<FsEntry | null> {
    const st = await lstat(path).catch(() => null);
    if (!st) return null;
    const below = {
      ...(inside(dirname(path), realRoot) ? {} : { readOnly: true as const }),
      ...(hidden(path) ? { hidden: true as const } : {}),
    };
    if (!st.isSymbolicLink()) {
      const dir = st.isDirectory();
      return { name, kind: dir ? "dir" : "file", size: dir ? 0 : st.size, mtime: Math.round(st.mtimeMs), ...below };
    }
    const target = await realpath(path).catch(() => null);
    const tst = target ? await stat(target).catch(() => null) : null;
    if (!target || !tst) return { name, kind: "link", size: 0, mtime: Math.round(st.mtimeMs), outside: true, ...below };
    const dir = tst.isDirectory();
    const external = inside(target, realRoot) ? {} : { external: true as const };
    return { name, kind: "link", size: dir ? 0 : tst.size, mtime: Math.round(tst.mtimeMs), target: dir ? "dir" : "file", ...external, ...below };
  }

  async function resolve(rootId: unknown, rel: unknown, opts: LocateOpts) {
    const root = typeof rootId === "string" ? deps.roots.get(rootId) : undefined;
    if (!root || !isAbsolute(root.path)) throw rootNotFound();
    const segments = segmentsOf(rel);
    const realRoot = await realpath(root.path).catch(() => {
      throw rootNotFound();
    });
    const abs = join(realRoot, ...segments);
    const real = await realOf(realRoot, segments, !!opts.mustExist);
    return { root, realRoot, segments, abs, real };
  }

  async function entryPathOf(realRoot: string, segments: string[], confineParent: boolean): Promise<string> {
    if (!segments.length) return realRoot;
    const parent = await realOf(realRoot, segments.slice(0, -1), false);
    if (confineParent && !inside(parent, realRoot)) throw outsideRoot();
    return join(parent, segments.at(-1)!);
  }

  return {
    roots: deps.roots,
    now,
    describe,
    async locate(rootId, rel, opts = {}) {
      const r = await resolve(rootId, rel, opts);
      const external = !inside(r.real, r.realRoot);
      if (opts.destructive && !r.segments.length) throw badPath();
      const entryPath = await entryPathOf(r.realRoot, r.segments, !!opts.destructive);
      if (external && !opts.readOut && !opts.destructive) throw outsideRoot();
      const entry = (await describe(entryPath, r.segments.at(-1) ?? basename(r.realRoot), r.realRoot)) ?? undefined;
      if (opts.mustExist && !entry) throw fileNotFound();
      return { ...r, entryPath, external, entry };
    },
    async recheck(loc, opts = {}) {
      const real = await realOf(loc.realRoot, loc.segments, false);
      if (opts.destructive) await entryPathOf(loc.realRoot, loc.segments, true);
      else if (!inside(real, loc.realRoot)) throw outsideRoot();
    },
  };
}
