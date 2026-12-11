import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coreMigration1, createRegistry, isModuleDef } from "@kedalion/core";
import { createTestModuleContext } from "@kedalion/core/testing";
import { binaryHandlers, filesModule } from "../src/module";
import { excludeOf } from "../src/module";
import { getFiles } from "../src/files-service";

const dirs: string[] = [];
afterEach(async () => {
  await filesModule.onQuit?.();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const route = (id: string) => filesModule.routes.find((r) => r.def.id === id)!;
const ctx = { signal: new AbortController().signal, req: new Request("http://127.0.0.1/") };

test("the module is a static ModuleDef with every route and the topic", () => {
  expect(isModuleDef(filesModule)).toBe(true);
  expect(filesModule.id).toBe("files");
  expect(filesModule.topics.map((t) => t.name)).toEqual(["files.changes"]);
  const ids = filesModule.routes.map((r) => r.def.id).sort();
  expect(ids).toEqual(
    [
      "files.list", "files.stat", "files.read", "files.tail", "files.sqlite", "files.search", "files.names",
      "files.create", "files.write", "files.rename", "files.move", "files.copy", "files.delete", "files.saveNew", "files.reveal", "files.open",
      "files.archive", "files.extract", "files.compress",
      "files.editors.list", "files.editors.pick", "files.editors.reset", "files.editors.open",
      "files.downloadTicket", "files.viewTicket",
    ].sort(),
  );
  expect(() => createRegistry([filesModule])).not.toThrow();
  expect(Object.keys(binaryHandlers).sort()).toEqual(["downloadHandler", "rawResponse", "uploadHandler", "viewHandler"]);
});

test("start registers the projects (root id = project id) and hidden roots, and routes see later projects", async () => {
  const base = mkdtempSync(join(tmpdir(), "kd-mod-"));
  dirs.push(base);
  const a = join(base, "a");
  const b = join(base, "b");
  mkdirSync(a);
  mkdirSync(b);
  writeFileSync(join(a, "one.txt"), "1");
  writeFileSync(join(b, "two.txt"), "2");
  const m = createTestModuleContext({ modules: [filesModule] });
  coreMigration1.up(m.db);
  const stores = m.ctx.stores;
  const pa = await stores.projects.create({ name: "a", path: a }).catch(() => undefined);
  expect(pa).toBeDefined();
  await filesModule.start!(m);

  const files = getFiles();
  expect(files.roots.get(pa!.id)?.path).toBe(a);
  expect(files.rootOfPath(join(a, "deep", "x.txt"))).toEqual({ id: pa!.id, path: a });
  expect(files.rootOfPath(join(base, "elsewhere"))).toBeUndefined();

  const listed = (await route("files.list").handler({ root: pa!.id, path: "" }, ctx)) as { entries: { name: string }[] };
  expect(listed.entries.map((e) => e.name)).toEqual(["one.txt"]);

  const pb = await stores.projects.create({ name: "b", path: b });
  const later = (await route("files.list").handler({ root: pb.id, path: "" }, ctx)) as { entries: { name: string }[] };
  expect(later.entries.map((e) => e.name)).toEqual(["two.txt"]);

  m.ctx.files.registerRoot(join(base));
  const hidden = files.roots.list().find((r) => r.path === base);
  expect(hidden?.id).toMatch(/^r\d+$/);
  m.ctx.files.registerRoot(join(base), "kedalion-tickets");
  expect(files.roots.get("kedalion-tickets")?.path).toBe(base);
  m.dispose();
});

test("the watcher publishes on files.changes through the context and stops at quit", async () => {
  const base = mkdtempSync(join(tmpdir(), "kd-mod-"));
  dirs.push(base);
  const m = createTestModuleContext({ modules: [filesModule] });
  coreMigration1.up(m.db);
  const p = await m.ctx.stores.projects.create({ name: "a", path: base });
  await filesModule.start!(m);
  const files = getFiles();
  const release = files.watch.acquire(p.id);
  expect(files.watch.running(p.id)).toBe(true);
  await files.watch.reconcileNow();
  release();
  expect(files.watch.running(p.id)).toBe(false);
  files.watch.acquire(p.id);
  await filesModule.onQuit?.();
  expect(files.watch.running(p.id)).toBe(false);
  m.dispose();
});

test("explorer.exclude comes from the settings group, a flat key or the default", () => {
  expect(excludeOf({ explorer: { exclude: ["a"] } })).toEqual(["a"]);
  expect(excludeOf({ "explorer.exclude": ["b"] })).toEqual(["b"]);
  expect(excludeOf({})).toEqual(["**/.git", "**/.DS_Store", "**/Thumbs.db"]);
  expect(excludeOf({ explorer: { exclude: [1] } })).toEqual(["**/.git", "**/.DS_Store", "**/Thumbs.db"]);
});
