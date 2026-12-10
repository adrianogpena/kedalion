import { watch as fsWatch } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { globMatch } from "@kedalion/platform/glob";
import { ignoreCase } from "./confine";
import type { FsEntry, RootTable, RootedFs } from "./service";
import type { Batch, Change } from "./topics";

export const BATCH_MS = 200;
export const RECONCILE_MS = 60_000;
export const DEGRADED_RECONCILE_MS = 15_000;
export const POLL_MS = 8_000;
export const OVERFLOW_CHANGES = 2000;
/** Decision R2 (invented numbers): a batch above this many events gets one extra reconcile after `R2_DELAY_MS`. */
export const R2_EVENTS = 1000;
export const R2_DELAY_MS = 2000;

export const DEFAULT_EXCLUDE = ["**/.git", "**/.DS_Store", "**/Thumbs.db"];
const GIT_FILES = ["HEAD", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REBASE_HEAD", "FETCH_HEAD", "ORIG_HEAD", "index", "packed-refs"];
const TEMP = /(\.upload-[0-9a-f-]{36}|\.compress-[0-9a-f-]{36}|\.kd-tmp)$/i;

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface WatchHandle {
  close(): void;
  onError(cb: (err: unknown) => void): void;
}

/** Starts a recursive watch of `dir`; `filename` is relative to it. Throws when it cannot start. */
export type WatchFn = (dir: string, listener: (eventType: string, filename: string | null) => void) => WatchHandle;

export const nodeWatch: WatchFn = (dir, listener) => {
  const w = fsWatch(dir, { recursive: true, persistent: false }, (type, name) => listener(type, name === null ? null : String(name)));
  return { close: () => w.close(), onError: (cb) => void w.on("error", cb) };
};

export interface WatcherDeps {
  fs: RootedFs;
  roots: RootTable;
  /** Sends the batch to the `files.changes` topic. */
  publish(batch: Batch): void;
  /** The `explorer.exclude` globs. */
  exclude?(): string[];
  watch?: WatchFn;
  timers?: Timers;
  /** An OS where spike S6 failed: reconcile every 15 s and every root counts as a share. */
  degraded?: boolean;
  /** Overrides the share test (default: real path starts with `\\` or `//`). */
  isShare?(real: string): boolean;
  /** Awaited at the start of each timer tick (the module re-reads the project list there). */
  refresh?(): Promise<void>;
  /** Logs a watcher error. */
  warn?(message: string): void;
}

export interface Watchers {
  acquire(rootId: string): () => void;
  onBatch(cb: (b: Batch) => void): () => void;
  running(rootId: string): boolean;
  reconcileNow(rootId?: string): Promise<void>;
  /** The folder `rel` of the root was listed to a client: it joins the reconcile snapshot. */
  noteListed(rootId: string, rel: string, entries: FsEntry[]): void;
  /** Starts the 60 s reconcile timer (the module start). */
  startTimer(): void;
  /** Resolves when no flush or reconcile is running (tests). */
  idle(): Promise<void>;
  stop(): void;
}

interface Sig {
  kind: FsEntry["kind"];
  size: number;
  mtime: number;
}

const sigOf = (e: FsEntry): Sig => ({ kind: e.kind, size: e.size, mtime: e.mtime });
const same = (a: Sig, b: Sig) => a.kind === b.kind && a.size === b.size && a.mtime === b.mtime;
const join2 = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);
const parentOf = (rel: string) => {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
};
const nameOf = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);

type Hint = "rename" | "change" | "git";

interface RootState {
  id: string;
  refs: number;
  real: string;
  handle?: WatchHandle;
  poll?: unknown;
  share: boolean;
  starting: Promise<void>;
  stopped: boolean;
  errored: boolean;
  pending: Map<string, Hint>;
  raw: number;
  flushTimer?: unknown;
  r2Timer?: unknown;
  snapshots: Map<string, Map<string, Sig>>;
  gitSigs?: Map<string, string>;
}

export function createWatchers(deps: WatcherDeps): Watchers {
  const timers: Timers = deps.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  };
  const watch = deps.watch ?? nodeWatch;
  const states = new Map<string, RootState>();
  const listeners = new Set<(b: Batch) => void>();
  const inflight = new Set<Promise<unknown>>();
  let tick: unknown;
  let closed = false;

  const track = <T>(p: Promise<T>): Promise<T> => {
    inflight.add(p);
    void p.then(
      () => inflight.delete(p),
      () => inflight.delete(p),
    );
    return p;
  };

  function publish(batch: Batch): void {
    for (const cb of [...listeners]) {
      try {
        cb(batch);
      } catch (err) {
        deps.warn?.(`files.changes listener failed: ${(err as Error).message}`);
      }
    }
    deps.publish(batch);
  }

  function emit(st: RootState, changes: Change[]): void {
    if (!changes.length) return;
    if (changes.length > OVERFLOW_CHANGES) publish({ project: st.id, changes: [], overflow: true });
    else publish({ project: st.id, changes });
  }

  const excludes = () => deps.exclude?.() ?? DEFAULT_EXCLUDE;

  /** True when `rel` matches an exclude glob (itself or a folder above it). */
  function excluded(rel: string): boolean {
    const segs = rel.split("/");
    return excludes().some((g) => segs.some((_, k) => globMatch(g, segs.slice(0, k + 1).join("/"), { ignoreCase })));
  }

  const known = (st: RootState, rel: string) => !!st.snapshots.get(parentOf(rel))?.has(nameOf(rel));

  /** A path to drop, or the `.git/<name>` change a marker raises. */
  function classify(st: RootState, rel: string): "drop" | "keep" | { git: string } {
    const segs = rel.split("/");
    if (nameOf(rel).endsWith(".lock")) return "drop";
    const g = segs.indexOf(".git");
    if (g >= 0) {
      const rest = segs.slice(g + 1);
      const prefix = segs.slice(0, g + 1).join("/");
      if (rest.length === 1 && GIT_FILES.includes(rest[0]!)) return { git: `${prefix}/${rest[0]}` };
      if (rest[0] === "refs") return { git: `${prefix}/refs` };
      return "drop";
    }
    if (TEMP.test(nameOf(rel))) return "drop";
    const nm = segs.indexOf("node_modules");
    if (nm >= 0 && nm < segs.length - 1) return "drop";
    if (excluded(rel) && !known(st, rel)) return "drop";
    return "keep";
  }

  function onEvent(st: RootState, type: string, filename: string | null): void {
    if (st.stopped || !filename) return;
    const rel = filename.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!rel) return;
    const c = classify(st, rel);
    if (c === "drop") return;
    st.raw++;
    if (typeof c === "object") st.pending.set(c.git, "git");
    else if (type === "rename" || !st.pending.has(rel)) st.pending.set(rel, type === "rename" ? "rename" : "change");
    st.flushTimer ??= timers.setTimeout(() => {
      st.flushTimer = undefined;
      void track(flush(st));
    }, BATCH_MS);
  }

  async function describeRel(st: RootState, rel: string): Promise<FsEntry | null> {
    return deps.fs.describe(join(st.real, ...rel.split("/")), nameOf(rel), st.real).catch(() => null);
  }

  function pairRenames(changes: Change[], before: Map<string, Sig>, after: Map<string, Sig>): Change[] {
    const gone = changes.filter((c) => c.kind === "deleted" && before.has(c.path));
    const born = changes.filter((c) => c.kind === "created" && after.has(c.path));
    const out = new Set<Change>();
    const renamed: Change[] = [];
    for (const d of gone) {
      const sd = before.get(d.path)!;
      const hits = born.filter((c) => !out.has(c) && same(sd, after.get(c.path)!));
      const back = gone.filter((g) => same(before.get(g.path)!, sd));
      if (hits.length !== 1 || back.length !== 1) continue;
      out.add(d);
      out.add(hits[0]!);
      renamed.push({ path: hits[0]!.path, kind: "renamed", from: d.path, to: hits[0]!.path });
    }
    return [...changes.filter((c) => !out.has(c)), ...renamed];
  }

  function updateSnapshot(st: RootState, rel: string, sig: Sig | null): void {
    const snap = st.snapshots.get(parentOf(rel));
    if (snap) sig ? snap.set(nameOf(rel), sig) : snap.delete(nameOf(rel));
    if (!sig || sig.kind === "dir") {
      if (!sig) for (const key of [...st.snapshots.keys()]) if (key === rel || key.startsWith(`${rel}/`)) st.snapshots.delete(key);
    }
  }

  async function flush(st: RootState): Promise<void> {
    const events = st.pending;
    const raw = st.raw;
    st.pending = new Map();
    st.raw = 0;
    if (st.stopped || !events.size) return;
    const changes: Change[] = [];
    const before = new Map<string, Sig>();
    const after = new Map<string, Sig>();
    for (const [path, hint] of events) {
      if (hint === "git") {
        changes.push({ path, kind: "changed" });
        continue;
      }
      const prev = st.snapshots.get(parentOf(path))?.get(nameOf(path));
      const entry = await describeRel(st, path);
      const sig = entry ? sigOf(entry) : null;
      if (prev) before.set(path, prev);
      if (sig) after.set(path, sig);
      if (!sig) changes.push({ path, kind: "deleted" });
      else if (prev) {
        if (hint === "change" || !same(prev, sig)) changes.push({ path, kind: "changed" });
      } else changes.push({ path, kind: hint === "rename" || st.snapshots.has(parentOf(path)) ? "created" : "changed" });
      updateSnapshot(st, path, sig);
    }
    if (st.stopped) return;
    emit(st, pairRenames(changes, before, after));
    if (raw > R2_EVENTS) armR2(st);
  }

  function armR2(st: RootState): void {
    if (st.r2Timer !== undefined) timers.clearTimeout(st.r2Timer);
    st.r2Timer = timers.setTimeout(() => {
      st.r2Timer = undefined;
      if (!st.stopped) void track(reconcile(st));
    }, R2_DELAY_MS);
  }

  async function listNow(st: RootState, rel: string): Promise<Map<string, Sig> | null> {
    let names: string[];
    try {
      names = await readdir(join(st.real, ...(rel ? rel.split("/") : [])));
    } catch {
      return null;
    }
    const out = new Map<string, Sig>();
    await Promise.all(
      names.map(async (name) => {
        const e = await deps.fs.describe(join(st.real, ...(rel ? rel.split("/") : []), name), name, st.real).catch(() => null);
        if (e) out.set(name, sigOf(e));
      }),
    );
    return out;
  }

  async function reconcileFolders(st: RootState): Promise<void> {
    const changes: Change[] = [];
    const before = new Map<string, Sig>();
    const after = new Map<string, Sig>();
    for (const [rel, snap] of [...st.snapshots]) {
      const cur = await listNow(st, rel);
      if (st.stopped) return;
      if (!cur) {
        st.snapshots.delete(rel);
        continue;
      }
      for (const [name, sig] of snap) {
        const path = join2(rel, name);
        const now2 = cur.get(name);
        if (!now2) {
          changes.push({ path, kind: "deleted" });
          before.set(path, sig);
        } else if (!same(sig, now2)) changes.push({ path, kind: "changed" });
      }
      for (const [name, sig] of cur) {
        const path = join2(rel, name);
        if (snap.has(name) || TEMP.test(name) || nameOf(name).endsWith(".lock") || (excluded(path) && !known(st, path))) continue;
        changes.push({ path, kind: "created" });
        after.set(path, sig);
      }
      const next = new Map<string, Sig>();
      for (const [name, sig] of cur) if (snap.has(name) || !(TEMP.test(name) || excluded(join2(rel, name)))) next.set(name, sig);
      st.snapshots.set(rel, next);
      for (const c of changes) if (c.kind === "deleted" && st.snapshots.has(c.path)) st.snapshots.delete(c.path);
    }
    emit(st, pairRenames(changes, before, after));
  }

  async function reconcileGit(st: RootState): Promise<void> {
    const sigs = new Map<string, string>();
    for (const name of GIT_FILES) {
      const s = await stat(join(st.real, ".git", name)).catch(() => null);
      if (s) sigs.set(name, `${s.mtimeMs}-${s.size}`);
    }
    const prev = st.gitSigs;
    st.gitSigs = sigs;
    if (!prev) return;
    const changes: Change[] = [];
    for (const name of new Set([...prev.keys(), ...sigs.keys()])) if (prev.get(name) !== sigs.get(name)) changes.push({ path: `.git/${name}`, kind: "changed" });
    emit(st, changes);
  }

  async function reconcile(st: RootState): Promise<void> {
    if (st.stopped) return;
    await st.starting.catch(() => {});
    if (st.errored && !st.share) {
      st.errored = false;
      st.handle?.close();
      st.handle = undefined;
      st.starting = begin(st);
      await st.starting;
      st.pending.clear();
      publish({ project: st.id, changes: [], overflow: true });
    }
    if (st.snapshots.size) await reconcileFolders(st);
    else await reconcileGit(st);
  }

  async function begin(st: RootState): Promise<void> {
    try {
      st.real = await realpath(deps.roots.get(st.id)?.path ?? "");
    } catch {
      st.real = deps.roots.get(st.id)?.path ?? "";
    }
    if (st.stopped) return;
    const isShare = deps.isShare ?? ((p: string) => /^(\\\\|\/\/)/.test(p));
    st.share = deps.degraded === true || isShare(st.real) || isShare(deps.roots.get(st.id)?.path ?? "");
    if (!st.share) {
      try {
        st.handle = watch(st.real, (type, name) => onEvent(st, type, name));
        st.handle.onError((err) => {
          st.errored = true;
          deps.warn?.(`watcher of ${st.id} failed: ${(err as Error).message}`);
        });
      } catch {
        st.share = true;
      }
    }
    if (st.share && st.poll === undefined) st.poll = timers.setInterval(() => void track(reconcile(st)), POLL_MS);
    await reconcileGit(st);
  }

  function stopRoot(st: RootState): void {
    st.stopped = true;
    st.handle?.close();
    st.handle = undefined;
    if (st.poll !== undefined) timers.clearInterval(st.poll);
    if (st.flushTimer !== undefined) timers.clearTimeout(st.flushTimer);
    if (st.r2Timer !== undefined) timers.clearTimeout(st.r2Timer);
    st.poll = st.flushTimer = st.r2Timer = undefined;
    st.pending.clear();
    st.snapshots.clear();
    states.delete(st.id);
  }

  const active = (id?: string) => [...states.values()].filter((s) => !s.stopped && (id === undefined || s.id === id));

  async function reconcileAll(id?: string): Promise<void> {
    for (const st of active(id)) await track(reconcile(st)).catch((err) => deps.warn?.(`reconcile of ${st.id} failed: ${(err as Error).message}`));
  }

  return {
    acquire(rootId) {
      let st = states.get(rootId);
      if (!st) {
        st = {
          id: rootId,
          refs: 0,
          real: "",
          share: false,
          starting: Promise.resolve(),
          stopped: false,
          errored: false,
          pending: new Map(),
          raw: 0,
          snapshots: new Map(),
        };
        states.set(rootId, st);
        st.starting = begin(st).catch((err) => deps.warn?.(`watcher of ${rootId} did not start: ${(err as Error).message}`));
        track(st.starting);
      }
      st.refs++;
      const own = st;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--own.refs <= 0 && !own.stopped) stopRoot(own);
      };
    },
    onBatch(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    running: (rootId) => !!states.get(rootId) && !states.get(rootId)!.stopped,
    reconcileNow: reconcileAll,
    noteListed(rootId, rel, entries) {
      const st = states.get(rootId);
      if (!st || st.stopped) return;
      const clean = rel.split(/[\\/]/).filter((s) => s && s !== ".").join("/");
      st.snapshots.set(clean, new Map(entries.map((e) => [e.name, sigOf(e)])));
    },
    startTimer() {
      if (tick !== undefined || closed) return;
      // A tick that arrives more than 2 minutes late is a resume: it reconciles like any tick, at once.
      tick = timers.setInterval(() => {
        void track(
          (async () => {
            await deps.refresh?.().catch(() => {});
            for (const st of [...states.values()]) if (!deps.roots.get(st.id)) stopRoot(st);
            await reconcileAll();
          })(),
        );
      }, deps.degraded ? DEGRADED_RECONCILE_MS : RECONCILE_MS);
    },
    async idle() {
      while (inflight.size) await Promise.allSettled([...inflight]);
    },
    stop() {
      closed = true;
      if (tick !== undefined) timers.clearInterval(tick);
      tick = undefined;
      for (const st of [...states.values()]) stopRoot(st);
    },
  };
}
