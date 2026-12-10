import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { coreMigration1, CORE_TABLES } from "../src/migrations/core-1";
import { createContext, createNotifier } from "../src/context";
import { collectQuitGuards, createCoreModule, quitBlockers } from "../src/core-module";
import { createConfirm } from "../src/confirm";
import {
  applySecret,
  createDialog,
  createProjectsStore,
  createUiState,
  reorderIds,
  secretView,
  UI_STATE_MAX_BYTES,
} from "../src/stores";
import type { Db } from "../src/ports";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "kd-stores-"));
  dirs.push(d);
  return d;
};
const newDb = (): Db => {
  const db = openDb(":memory:");
  coreMigration1.up(db);
  return db;
};
const fails = async (p: unknown) => {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    return e as { code: string; message: string; kind: string };
  }
  throw new Error("expected a rejection");
};

test("core migration 1 creates every core table", () => {
  const db = newDb();
  const names = db.all<{ name: string }>("select name from sqlite_master where type = 'table'").map((r) => r.name);
  for (const t of CORE_TABLES) expect(names).toContain(t);
  db.run("insert into window_state (id, kind, view) values ('pop1', 'popout', 'agents')");
  expect(db.get<{ x: number | null }>("select x from window_state")?.x).toBeNull();
});

test("projects: rules, ids, order and unchanged path skips the pick", async () => {
  const folder = tmp();
  const picked = new Set<string>([folder]);
  const db = newDb();
  const store = createProjectsStore({ db, takePickedFolder: (p) => picked.delete(p) });
  expect((await fails(store.create({ name: "  ", path: folder }))).code).toBe("badProjectName");
  expect((await fails(store.create({ name: "x".repeat(81), path: folder }))).message).toBe("The name must have 1 to 80 characters.");
  expect((await fails(store.create({ name: "a", path: "relative" }))).code).toBe("badProjectPath");
  expect((await fails(store.create({ name: "a", path: join(folder, "other") }))).code).toBe("pickFolderFirst");
  const p = await store.create({ name: " Alpha ", path: folder });
  expect(p.name).toBe("Alpha");
  expect(p.id).toMatch(/^[0-9a-f]{12}$/);
  expect((await fails(store.create({ name: "b", path: folder }))).code).toBe("pickFolderFirst");
  const renamed = await store.update(p.id, { name: "Beta", path: folder });
  expect(renamed.name).toBe("Beta");
  const file = join(folder, "f.txt");
  writeFileSync(file, "x");
  picked.add(file);
  expect((await fails(store.update(p.id, { path: file }))).code).toBe("badProjectPath");
  expect((await fails(store.get("nope"))).code).toBe("recordNotFound");
  const sub = join(folder, "sub");
  mkdirSync(sub);
  picked.add(sub);
  const q = await store.create({ name: "Gamma", path: sub });
  expect((await store.reorder([q.id, "ghost"])).map((x) => x.id)).toEqual([q.id, p.id]);
  await store.remove(q.id);
  expect((await store.list()).map((x) => x.id)).toEqual([p.id]);
});

test("projects: at most 500 records", async () => {
  const folder = tmp();
  const db = newDb();
  const store = createProjectsStore({ db, takePickedFolder: () => true });
  for (let i = 0; i < 500; i++) {
    db.run("insert into projects (id, path, name, position) values (?, ?, ?, ?)", [`p${i}`, folder, `n${i}`, i]);
  }
  expect((await fails(store.create({ name: "x", path: folder }))).code).toBe("storeFull");
});

test("record helpers: reorder and secrets", () => {
  expect(reorderIds(["a", "b", "c"], ["c", "x", "a"])).toEqual(["c", "a", "b"]);
  expect(secretView("s")).toEqual({ hasSecret: true });
  expect(secretView(undefined)).toEqual({ hasSecret: false });
  expect(applySecret("old", undefined)).toBe("old");
  expect(applySecret("old", "")).toBeUndefined();
  expect(() => applySecret(undefined, "x".repeat(65_537))).toThrow("The secret is too long.");
});

test("ui state limits", () => {
  const ui = createUiState(newDb());
  expect(ui.get("k")).toEqual({ value: null });
  ui.put("k", { a: 1 });
  ui.put("k", { b: 2 });
  expect(ui.get("k")).toEqual({ value: { b: 2 } });
  for (let i = 1; i < 50; i++) ui.put(`k${i}`, {});
  expect(() => ui.put("one-too-many", {})).toThrow("Invalid request.");
  ui.put("k", { c: 3 });
  expect(() => ui.put("x".repeat(101), {})).toThrow("Invalid request.");
  expect(() => ui.put("k", [1])).toThrow("Invalid request.");
  expect(() => ui.put("k", "s")).toThrow("Invalid request.");
  expect(() => ui.put("k", { s: "x".repeat(UI_STATE_MAX_BYTES) })).toThrow("Invalid request.");
});

test("dialog: list errors, hidden entries, mkdir names and picks", async () => {
  const root = tmp();
  mkdirSync(join(root, "d"));
  writeFileSync(join(root, ".hid"), "x");
  writeFileSync(join(root, "f.txt"), "abc");
  const now = { t: 1000 };
  const dialog = createDialog({ db: newDb(), home: root, platform: "linux", now: () => now.t });
  expect((await fails(dialog.list("rel"))).message).toBe("Invalid path.");
  const missing = await fails(dialog.list(join(root, "nope")));
  expect([missing.code, missing.message]).toEqual(["notFound", "Not found."]);
  const notDir = await fails(dialog.list(join(root, "f.txt")));
  expect(notDir.code).toBe("notFound");
  const l = await dialog.list(root);
  expect(l.entries.map((e) => [e.name, e.kind, e.hidden ?? false])).toEqual([
    ["d", "dir", false],
    [".hid", "file", true],
    ["f.txt", "file", false],
  ]);
  expect(l.truncated).toBe(false);
  expect(await dialog.stat(join(root, "d"))).toEqual({ exists: true, kind: "dir" });
  expect(await dialog.stat(join(root, "zz"))).toEqual({ exists: false });
  for (const bad of ["", " ", ".", "..", "a/b", "a:b", "a*b"]) {
    expect((await fails(dialog.mkdir(root, bad))).code).toBe("badName");
  }
  expect((await fails(dialog.mkdir(root, "d"))).message).toBe("A folder with this name already exists.");
  expect(await dialog.mkdir(root, " new ")).toEqual({ path: join(root, "new") });

  dialog.commit("folder", join(root, "d"), "proj");
  expect((await dialog.places("proj")).start).toBe(join(root, "d"));
  expect((await dialog.places("proj")).recents).toEqual([join(root, "d")]);
  expect(dialog.takeOpened(join(root, "d"))).toBe(true);
  expect(dialog.takeOpened(join(root, "d"))).toBe(false);
  dialog.commit("save", join(root, "out.txt"));
  now.t += 11 * 60_000;
  expect(dialog.takeSaveTarget(join(root, "out.txt"))).toBe(false);
  expect(() => dialog.commit("open", join(root, "f.txt"), "x".repeat(81))).toThrow("Invalid request.");
});

test("notifier: ring, do-not-disturb mutes agents unless forced", () => {
  const toasts: [string, string][] = [];
  const published: unknown[] = [];
  let dnd = true;
  const n = createNotifier({
    desktop: { notify: (v, t) => void toasts.push([v, t.title ?? ""]) },
    doNotDisturb: () => dnd,
    publish: (_t, d) => void published.push(d),
  });
  expect(n.notify("agents", { body: "a" }).muted).toBe(true);
  expect(n.notify("agents", { body: "b", force: true }).muted).toBe(false);
  expect(n.notify("dashboard", { body: "c", title: "T" }).muted).toBe(false);
  expect(toasts).toEqual([
    ["agents", "Kedalion"],
    ["dashboard", "T"],
  ]);
  expect(n.log().map((e) => e.body)).toEqual(["c", "b", "a"]);
  dnd = false;
  for (let i = 0; i < 250; i++) n.notify("dashboard", { body: String(i) });
  expect(n.log()).toHaveLength(200);
  expect(published).toHaveLength(253);
});

function coreSetup(opts: { guards?: (() => string | undefined)[]; answer?: boolean } = {}) {
  const db = newDb();
  const exits: number[] = [];
  const opened: string[] = [];
  const confirm = createConfirm({ deliver: () => {}, noWindowMs: 5 });
  const handle = createContext({
    origin: () => "http://127.0.0.1:1",
    desktop: { openExternal: (u) => void opened.push(u) },
    notifications: createNotifier({ desktop: { notify: () => {} }, doNotDisturb: () => false }),
    stores: {
      projects: createProjectsStore({ db, takePickedFolder: () => true }),
      uiState: createUiState(db),
      dialog: createDialog({ db, home: tmp(), platform: "linux" }),
    },
    log: (() => ({})) as never,
    approvals: {} as never,
  });
  const timers: (() => void)[] = [];
  const mod = createCoreModule({
    ctx: handle.ctx,
    config: {} as never,
    confirm,
    approvals: {} as never,
    info: () => ({}),
    openConfigFile: () => {},
    quitGuards: () => opts.guards ?? [],
    exit: () => void exits.push(1),
    setTimer: (fn) => void timers.push(fn),
  });
  const call = (id: string, input: unknown) => mod.routes.find((r) => r.def.id === id)!.handler(input, {} as never) as Promise<any>;
  return { call, confirm, exits, timers, opened, handle, mod };
}

test("core routes: ui.state limits, openExternal scheme, window.list without a host", async () => {
  const { call, opened } = coreSetup();
  expect(await call("ui.state.get", { key: "kedalion.a.b" })).toEqual({ value: null });
  expect((await fails(() => call("ui.state.put", { key: "k", value: [] }))).message).toBe("Invalid request.");
  await call("link.openExternal", { url: "https://example.com/x" });
  expect(opened).toEqual(["https://example.com/x"]);
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "nope"]) {
    const e = await fails(() => call("link.openExternal", { url }));
    expect([e.code, e.kind]).toEqual(["badRequest", "invalid"]);
  }
  expect(await call("window.list", {})).toEqual({ supported: false, windows: [] });
  expect(await call("window.popOut", { view: "agents" })).toEqual({ supported: false });
});

test("context slots throw notReady until filled", () => {
  const { handle } = coreSetup();
  expect(() => handle.ctx.files.registerRoot("/x")).toThrow("files.registerRoot is not ready");
  expect(() => handle.ctx.subscribe("status", () => {})).toThrow("subscribe is not ready");
  const roots: string[] = [];
  handle.fill({ registerRoot: (p) => void roots.push(p) });
  handle.ctx.files.registerRoot("/x");
  expect(roots).toEqual(["/x"]);
});

test("quit guard: no blockers quits 200 ms later; blockers ask and a decline stays", async () => {
  const a = coreSetup();
  expect(await a.call("app.quit", {})).toEqual({ quitting: true });
  expect(a.exits).toEqual([]);
  a.timers[0]!();
  expect(a.exits).toEqual([1]);

  expect(await quitBlockers([() => "x", () => undefined, async () => "y"])).toEqual(["x", "y"]);
});

test("quit guard aggregation reads modules and tool guards", async () => {
  const guards = collectQuitGuards(
    [
      { quitGuard: () => "module", tools: [] },
      { tools: [{ quitGuard: (c: unknown) => `tool ${String(c)}` } as never, {} as never] },
    ],
    "ctx",
  );
  expect(await quitBlockers(guards)).toEqual(["module", "tool ctx"]);
});

test("a declined quit does not exit", async () => {
  const b = coreSetup({ guards: [() => "busy"] });
  const asked: string[] = [];
  const confirm = createConfirm({
    deliver: (page, m) => {
      if (!("withdraw" in m)) {
        asked.push(m.message);
        queueMicrotask(() => confirm.answer(page, { id: m.id, ok: false }));
      }
    },
  });
  confirm.connectPage("p");
  const mod = createCoreModule({
    ctx: b.handle.ctx,
    config: {} as never,
    confirm,
    approvals: {} as never,
    info: () => ({}),
    openConfigFile: () => {},
    quitGuards: () => [() => "busy", () => "more"],
    exit: () => void b.exits.push(1),
    setTimer: (fn) => void b.timers.push(fn),
  });
  const r = await (mod.routes.find((x) => x.def.id === "app.quit")!.handler({}, {} as never) as Promise<unknown>);
  expect(r).toEqual({ quitting: false });
  expect(asked).toEqual(["busy\nmore"]);
  expect(b.timers).toEqual([]);
});
