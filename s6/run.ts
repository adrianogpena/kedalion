import { watch, mkdtempSync, mkdirSync, writeFileSync, appendFileSync, renameSync, unlinkSync, readdirSync, statSync, rmSync, writeFileSync as wf } from "node:fs";
import { join, relative, sep } from "node:path";
import { tmpdir } from "node:os";

const RECONCILE_MS = Number(process.env.RECONCILE_MS ?? 60000);
const FOLDERS = 20;
const CREATE = 3000, APPEND = 1500, RENAME = 300, DELETE = 200;
const TOTAL = CREATE + APPEND + RENAME + DELETE;
const BURST_MS = 1000;

type Meta = { size: number; mtime: number };
type Model = Map<string, Meta>;

const root = mkdtempSync(join(tmpdir(), "s6-"));
const dirs: string[] = [];
for (let i = 0; i < FOLDERS; i++) { const d = join(root, `d${i}`); mkdirSync(d); dirs.push(d); }

function rel(p: string) { return relative(root, p).split(sep).join("/"); }
function statMeta(p: string): Meta | null {
  try { const s = statSync(p); return s.isFile() ? { size: s.size, mtime: Math.round(s.mtimeMs) } : null; } catch { return null; }
}
function diskSet(): Model {
  const m: Model = new Map();
  for (const d of dirs) for (const n of readdirSync(d)) { const meta = statMeta(join(d, n)); if (meta) m.set(rel(join(d, n)), meta); }
  return m;
}
function diff(model: Model, disk: Model) {
  let missingNames = 0, extraNames = 0, staleMeta = 0;
  for (const [k, v] of disk) { const o = model.get(k); if (!o) missingNames++; else if (o.size !== v.size || o.mtime !== v.mtime) staleMeta++; }
  for (const k of model.keys()) if (!disk.has(k)) extraNames++;
  return { missingNames, extraNames, staleMeta, equal: missingNames + extraNames + staleMeta === 0 };
}

type W = { name: string; model: Model; events: number; batches: number; overflow: number; errors: number; pending: Set<string>; timer: ReturnType<typeof setTimeout> | null; handle: ReturnType<typeof watch>; };

function applyPath(model: Model, rp: string) {
  const meta = statMeta(join(root, rp));
  if (meta) model.set(rp, meta); else model.delete(rp);
}
function flush(w: W) {
  w.timer = null;
  if (w.pending.size === 0) return;
  w.batches++;
  if (w.pending.size > 2000) w.overflow++;
  for (const rp of w.pending) applyPath(w.model, rp);
  w.pending.clear();
}
function makeWatcher(name: string, mode: "batch" | "debounce", ms: number): W {
  const handle = watch(root, { recursive: true });
  const w: W = { name, model: new Map(), events: 0, batches: 0, overflow: 0, errors: 0, pending: new Set(), timer: null, handle };
  handle.on("change", (_t, filename) => {
    w.events++;
    if (filename) w.pending.add(String(filename).split(sep).join("/"));
    if (mode === "batch") { if (!w.timer) w.timer = setTimeout(() => flush(w), ms); }
    else { if (w.timer) clearTimeout(w.timer); w.timer = setTimeout(() => flush(w), ms); }
  });
  handle.on("error", () => { w.errors++; w.overflow++; });
  return w;
}

const A = makeWatcher("files-batch-200ms", "batch", 200);
const B = makeWatcher("agents-index-debounce-300ms", "debounce", 300);
const watchers = [A, B];

type Op = { k: "create" | "append" | "rename" | "delete"; p: string; to?: string };
function planOps(): Op[] {
  const ops: Op[] = [];
  const live: string[] = [];
  let n = 0;
  const kinds: Op["k"][] = [];
  for (let i = 0; i < CREATE; i++) kinds.push("create");
  for (let i = 0; i < APPEND; i++) kinds.push("append");
  for (let i = 0; i < RENAME; i++) kinds.push("rename");
  for (let i = 0; i < DELETE; i++) kinds.push("delete");
  for (let i = kinds.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
  for (let k of kinds) {
    if (k !== "create" && live.length === 0) k = "create";
    if (k === "create") { const p = join(dirs[n % FOLDERS], `f${n++}.txt`); live.push(p); ops.push({ k, p }); }
    else {
      const idx = Math.floor(Math.random() * live.length);
      const p = live[idx];
      if (k === "append") ops.push({ k, p });
      else if (k === "rename") { const to = join(dirs[n % FOLDERS], `r${n++}.txt`); live[idx] = to; ops.push({ k, p, to }); }
      else { live.splice(idx, 1); ops.push({ k, p }); }
    }
  }
  return ops;
}
function exec(o: Op) {
  if (o.k === "create") writeFileSync(o.p, "x".repeat(64));
  else if (o.k === "append") appendFileSync(o.p, "more");
  else if (o.k === "rename") renameSync(o.p, o.to!);
  else unlinkSync(o.p);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ops = planOps();
const t0 = performance.now();
let i = 0;
while (i < ops.length) {
  const due = Math.min(ops.length, Math.ceil(((performance.now() - t0) / BURST_MS) * ops.length));
  while (i < due) exec(ops[i++]);
  await sleep(5);
}
const burstMs = Math.round(performance.now() - t0);

await sleep(2000);
for (const w of watchers) flush(w);

const disk1 = diskSet();
const before = watchers.map((w) => ({ w, d: diff(w.model, disk1) }));

const rest = Math.max(0, RECONCILE_MS - (performance.now() - t0));
await sleep(rest);
for (const w of watchers) flush(w);

const reconcileStart = performance.now();
const disk2 = diskSet();
const results = before.map(({ w, d }) => {
  const reconcileDiff = diff(w.model, disk2);
  for (const rp of [...w.model.keys()]) if (!disk2.has(rp)) w.model.delete(rp);
  for (const [k, v] of disk2) w.model.set(k, v);
  const after = diff(w.model, diskSet());
  return {
    watcher: w.name,
    eventsReceived: w.events,
    batches: w.batches,
    overflowCount: w.overflow,
    watcherErrors: w.errors,
    missedNamesBeforeReconcile: d.missingNames,
    extraNamesBeforeReconcile: d.extraNames,
    staleMetaBeforeReconcile: d.staleMeta,
    healedByReconcile: reconcileDiff.missingNames + reconcileDiff.extraNames + reconcileDiff.staleMeta,
    equalAfterReconcile: after.equal,
  };
});
const reconcileMs = Math.round(performance.now() - reconcileStart);

for (const w of watchers) w.handle.close();

const out = {
  platform: process.platform,
  bun: (globalThis as any).Bun?.version ?? null,
  folders: FOLDERS,
  ops: { total: TOTAL, create: CREATE, append: APPEND, rename: RENAME, delete: DELETE },
  burstMs,
  reconcileAfterMs: RECONCILE_MS,
  reconcileMs,
  filesOnDisk: disk2.size,
  results,
  pass: results.every((r) => r.equalAfterReconcile),
};
wf(join(import.meta.dir, `result-${process.platform}.json`), JSON.stringify(out, null, 2));
rmSync(root, { recursive: true, force: true });
console.log(JSON.stringify(out, null, 2));
