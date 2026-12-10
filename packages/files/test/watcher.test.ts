import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FsEntry } from "../src/service";
import type { Batch } from "../src/topics";
import { createWatchers, type Timers, type WatchFn, type Watchers } from "../src/watcher";
import { fixture, type Fixture } from "./helpers";

class FakeClock implements Timers {
  time = 0;
  private next = 1;
  private jobs = new Map<number, { at: number; fn: () => void; every?: number }>();
  setTimeout(fn: () => void, ms: number) {
    const id = this.next++;
    this.jobs.set(id, { at: this.time + ms, fn });
    return id;
  }
  setInterval(fn: () => void, ms: number) {
    const id = this.next++;
    this.jobs.set(id, { at: this.time + ms, fn, every: ms });
    return id;
  }
  clearTimeout(h: unknown) {
    this.jobs.delete(h as number);
  }
  clearInterval(h: unknown) {
    this.jobs.delete(h as number);
  }
  pending() {
    return this.jobs.size;
  }
  advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.jobs.entries()].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, job] = due;
      this.time = job.at;
      if (job.every) job.at += job.every;
      else this.jobs.delete(id);
      job.fn();
    }
    this.time = end;
  }
}

let f: Fixture;
let clock: FakeClock;
let batches: Batch[];
let emit: (type: string, name: string | null) => void;
let closed: number;
let watchStarts: number;
let w: Watchers;
let exclude: string[] | undefined;
let failWatch = false;
let errorCb: ((err: unknown) => void) | undefined;

const fakeWatch: WatchFn = (_dir, listener) => {
  if (failWatch) throw new Error("ENOSPC");
  watchStarts++;
  emit = listener;
  return { close: () => void closed++, onError: (cb) => void (errorCb = cb) };
};

function make(extra: { degraded?: boolean; isShare?: (p: string) => boolean } = {}) {
  w = createWatchers({
    fs: f.fs,
    roots: f.fs.roots,
    publish: (b) => void batches.push(b),
    exclude: () => exclude ?? ["**/.git", "**/.DS_Store", "**/Thumbs.db"],
    watch: fakeWatch,
    timers: clock,
    ...extra,
  });
  return w;
}

const flush = async () => {
  clock.advance(200);
  await w.idle();
};
const all = () => batches.flatMap((b) => b.changes);

beforeEach(() => {
  f = fixture();
  clock = new FakeClock();
  batches = [];
  closed = 0;
  watchStarts = 0;
  exclude = undefined;
  failWatch = false;
  errorCb = undefined;
});
afterEach(() => {
  w?.stop();
  f.cleanup();
});

const entries = (...names: [string, FsEntry["kind"], number?, number?][]): FsEntry[] =>
  names.map(([name, kind, size = 0, mtime = 0]) => ({ name, kind, size, mtime }));

test("acquire starts one watcher per root and the last release stops it", async () => {
  make();
  const r1 = w.acquire(f.root);
  const r2 = w.acquire(f.root);
  await w.idle();
  expect(watchStarts).toBe(1);
  expect(w.running(f.root)).toBe(true);
  r1();
  expect(w.running(f.root)).toBe(true);
  r2();
  r2();
  expect(w.running(f.root)).toBe(false);
  expect(closed).toBe(1);
});

test("events are batched every 200 ms and classified by what is on disk", async () => {
  make();
  w.acquire(f.root);
  await w.idle();
  writeFileSync(join(f.dir, "new.txt"), "x");
  emit("rename", "new.txt");
  emit("change", "new.txt");
  emit("rename", "gone.txt");
  clock.advance(100);
  expect(batches).toHaveLength(0);
  await flush();
  expect(batches).toHaveLength(1);
  expect(batches[0]).toEqual({
    project: f.root,
    changes: [
      { path: "new.txt", kind: "created" },
      { path: "gone.txt", kind: "deleted" },
    ],
  });
});

test("a change inside a listed folder is changed, and a later reconcile does not repeat it", async () => {
  f.file("a.txt", "1");
  make();
  w.acquire(f.root);
  await w.idle();
  w.noteListed(f.root, "", entries(["a.txt", "file", 1, 0]));
  writeFileSync(join(f.dir, "a.txt"), "22");
  emit("change", "a.txt");
  writeFileSync(join(f.dir, "b.txt"), "x");
  emit("rename", "b.txt");
  await flush();
  expect(all().map((c) => `${c.kind}:${c.path}`).sort()).toEqual(["changed:a.txt", "created:b.txt"]);
  batches.length = 0;
  await w.reconcileNow(f.root);
  expect(batches).toEqual([]);
});

test("a matching delete and create is one renamed change", async () => {
  const p = f.file("old.txt", "payload");
  utimesSync(p, new Date(5_000_000), new Date(5_000_000));
  make();
  w.acquire(f.root);
  await w.idle();
  w.noteListed(f.root, "", entries(["old.txt", "file", 7, 5_000_000]));
  renameSync(p, join(f.dir, "new.txt"));
  emit("rename", "old.txt");
  emit("rename", "new.txt");
  await flush();
  expect(all()).toEqual([{ path: "new.txt", kind: "renamed", from: "old.txt", to: "new.txt" }]);
});

test("noise is dropped, git markers become changes on .git/<name>", async () => {
  make();
  w.acquire(f.root);
  await w.idle();
  for (const name of [
    ".git/objects/ab/cd",
    ".git/index.lock",
    ".git/logs/HEAD",
    "x.lock",
    "a.txt.kd-tmp",
    "b.upload-123e4567-e89b-12d3-a456-426614174000",
    "c.compress-123e4567-e89b-12d3-a456-426614174000",
    "node_modules/pkg/index.js",
    ".DS_Store",
    "sub/Thumbs.db",
  ]) {
    emit("rename", name);
  }
  await flush();
  expect(batches).toEqual([]);
  emit("change", ".git/HEAD");
  emit("change", ".git/index");
  emit("rename", ".git/refs/heads/main");
  emit("change", ".git/refs/tags/v1");
  await flush();
  expect(all().sort((a, b) => a.path.localeCompare(b.path))).toEqual([
    { path: ".git/HEAD", kind: "changed" },
    { path: ".git/index", kind: "changed" },
    { path: ".git/refs", kind: "changed" },
  ]);
});

test("explorer.exclude drops events unless the entry is revealed in a listed folder", async () => {
  exclude = ["*.log", "build"];
  make();
  w.acquire(f.root);
  await w.idle();
  writeFileSync(join(f.dir, "x.log"), "x");
  writeFileSync(join(f.dir, "keep.txt"), "x");
  emit("rename", "x.log");
  emit("rename", "build/out.js");
  emit("rename", "keep.txt");
  await flush();
  expect(all()).toEqual([{ path: "keep.txt", kind: "created" }]);
  batches.length = 0;
  w.noteListed(f.root, "", entries(["x.log", "file", 1, 0]));
  emit("change", "x.log");
  await flush();
  expect(all()).toEqual([{ path: "x.log", kind: "changed" }]);
});

test("more than 2000 changes publish an overflow batch", async () => {
  make();
  w.acquire(f.root);
  await w.idle();
  for (let i = 0; i < 2001; i++) emit("rename", `gone/${i}.txt`);
  await flush();
  expect(batches).toEqual([{ project: f.root, changes: [], overflow: true }]);
});

test("decision R2: a batch over 1000 events gets one extra reconcile 2 s later", async () => {
  make();
  w.acquire(f.root);
  await w.idle();
  w.noteListed(f.root, "", []);
  writeFileSync(join(f.dir, "lost.txt"), "the event for this file was dropped");
  for (let i = 0; i < 1001; i++) emit("change", "busy.txt");
  await flush();
  batches.length = 0;
  clock.advance(1999);
  await w.idle();
  expect(batches).toEqual([]);
  clock.advance(1);
  await w.idle();
  expect(all()).toEqual([{ path: "lost.txt", kind: "created" }]);
});

test("R2: a new big batch re-arms the timer, a small batch arms none, stopping cancels it", async () => {
  make();
  const release = w.acquire(f.root);
  await w.idle();
  w.noteListed(f.root, "", []);
  for (let i = 0; i < 1001; i++) emit("change", "busy.txt");
  await flush();
  clock.advance(1500);
  for (let i = 0; i < 1001; i++) emit("change", "busy.txt");
  await flush();
  batches.length = 0;
  writeFileSync(join(f.dir, "late.txt"), "x");
  clock.advance(1900);
  await w.idle();
  expect(batches).toEqual([]);
  clock.advance(100);
  await w.idle();
  expect(all()).toEqual([{ path: "late.txt", kind: "created" }]);

  batches.length = 0;
  for (let i = 0; i < 1000; i++) emit("change", "calm.txt");
  await flush();
  const timersBefore = clock.pending();
  for (let i = 0; i < 1001; i++) emit("change", "busy.txt");
  await flush();
  expect(clock.pending()).toBe(timersBefore + 1);
  release();
  expect(clock.pending()).toBe(0);
});

test("the 60 s reconcile heals a lost event: created, changed and deleted", async () => {
  const gone = f.file("gone.txt", "g");
  f.file("same.txt", "s");
  f.file("edit.txt", "1");
  make();
  w.acquire(f.root);
  await w.idle();
  w.startTimer();
  const snap: [string, FsEntry["kind"], number, number][] = [];
  for (const n of ["gone.txt", "same.txt", "edit.txt"]) {
    const st = (await f.fs.describe(join(f.dir, n), n, f.dir))!;
    snap.push([n, "file", st.size, st.mtime]);
  }
  w.noteListed(f.root, "", entries(...snap));
  rmSync(gone);
  writeFileSync(join(f.dir, "edit.txt"), "twice as long");
  writeFileSync(join(f.dir, "fresh.txt"), "x");
  clock.advance(59_999);
  await w.idle();
  expect(batches).toEqual([]);
  clock.advance(1);
  await w.idle();
  expect(batches).toHaveLength(1);
  expect(all().map((c) => `${c.kind}:${c.path}`).sort()).toEqual(["changed:edit.txt", "created:fresh.txt", "deleted:gone.txt"]);
  batches.length = 0;
  clock.advance(60_000);
  await w.idle();
  expect(batches).toEqual([]);
});

test("reconcile ignores temp files and excluded names it never showed", async () => {
  make();
  w.acquire(f.root);
  await w.idle();
  w.noteListed(f.root, "", []);
  writeFileSync(join(f.dir, "a.kd-tmp"), "x");
  writeFileSync(join(f.dir, ".DS_Store"), "x");
  writeFileSync(join(f.dir, "ok.txt"), "x");
  await w.reconcileNow();
  expect(all()).toEqual([{ path: "ok.txt", kind: "created" }]);
});

test("a deleted listed folder is dropped quietly and reconcileNow(rootId) serves one root", async () => {
  mkdirSync(join(f.dir, "d"));
  make();
  w.acquire(f.root);
  await w.idle();
  w.noteListed(f.root, "d", entries(["x.txt", "file", 1, 1]));
  rmSync(join(f.dir, "d"), { recursive: true });
  await w.reconcileNow(f.root);
  expect(batches).toEqual([]);
  await w.reconcileNow("nope");
});

test("a server-only root re-stats the git marker files", async () => {
  mkdirSync(join(f.dir, ".git"));
  writeFileSync(join(f.dir, ".git", "HEAD"), "ref: refs/heads/main");
  make();
  w.acquire(f.root);
  await w.idle();
  await w.reconcileNow();
  expect(batches).toEqual([]);
  writeFileSync(join(f.dir, ".git", "HEAD"), "ref: refs/heads/other-branch");
  writeFileSync(join(f.dir, ".git", "index"), "x");
  await w.reconcileNow();
  expect(all().map((c) => c.path).sort()).toEqual([".git/HEAD", ".git/index"]);
});

test("a share polls every 8 s instead of watching", async () => {
  make({ isShare: () => true });
  w.acquire(f.root);
  await w.idle();
  expect(watchStarts).toBe(0);
  w.noteListed(f.root, "", []);
  writeFileSync(join(f.dir, "a.txt"), "x");
  clock.advance(7999);
  await w.idle();
  expect(batches).toEqual([]);
  clock.advance(1);
  await w.idle();
  expect(all()).toEqual([{ path: "a.txt", kind: "created" }]);
});

test("a watcher that cannot start falls back to the poll", async () => {
  failWatch = true;
  make();
  w.acquire(f.root);
  await w.idle();
  w.noteListed(f.root, "", []);
  writeFileSync(join(f.dir, "a.txt"), "x");
  clock.advance(8000);
  await w.idle();
  expect(all()).toEqual([{ path: "a.txt", kind: "created" }]);
});

test("a watcher that errored is restarted by the next reconcile, with an overflow batch", async () => {
  make();
  w.acquire(f.root);
  await w.idle();
  errorCb?.(new Error("overrun"));
  await w.reconcileNow(f.root);
  expect(watchStarts).toBe(2);
  expect(closed).toBe(1);
  expect(batches).toEqual([{ project: f.root, changes: [], overflow: true }]);
});

test("onBatch listeners get every batch and can leave", async () => {
  make();
  w.acquire(f.root);
  await w.idle();
  const seen: Batch[] = [];
  const off = w.onBatch((b) => void seen.push(b));
  writeFileSync(join(f.dir, "a.txt"), "x");
  emit("rename", "a.txt");
  await flush();
  off();
  writeFileSync(join(f.dir, "b.txt"), "x");
  emit("rename", "b.txt");
  await flush();
  expect(seen).toHaveLength(1);
  expect(batches).toHaveLength(2);
});

test("stop closes watchers and clears the timers", async () => {
  make();
  w.acquire(f.root);
  w.startTimer();
  await w.idle();
  emit("rename", "a.txt");
  w.stop();
  expect(closed).toBe(1);
  expect(clock.pending()).toBe(0);
});
