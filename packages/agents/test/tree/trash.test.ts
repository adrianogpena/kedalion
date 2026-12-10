import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations } from "../../src/ext/g5";
import { createTrash } from "../../src/ext/g14";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "agtrash-"));
  dirs.push(root);
  const db = openDb(":memory:");
  for (const m of agentsMigrations) m.up(db);
  const acc = join(root, "acc");
  const proj = join(acc, "projects", "p");
  mkdirSync(proj, { recursive: true });
  let t = 1_000_000;
  const trash = createTrash({ db, home: join(root, "home"), now: () => t });
  const make = (id: string) => {
    const file = join(proj, `${id}.jsonl`);
    writeFileSync(file, `{"id":"${id}"}`);
    mkdirSync(join(proj, id, "sub"), { recursive: true });
    writeFileSync(join(proj, id, "sub", "x.txt"), "x");
    return file;
  };
  return { root, acc, proj, trash, make, db, tick: (ms: number) => (t += ms) };
}

describe("trash", () => {
  test("moves transcript and companion, restore puts them back", () => {
    const { root, acc, trash, make } = setup();
    const file = make("abc");
    const r = trash.trash({ id: "abc", account: "a", path: file, title: "T" }, () => false);
    expect(r).toMatchObject({ ok: true, entry: { id: "abc", account: "a", title: "T", originalPath: file } });
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(root, "home", "agents-trash", "abc.jsonl"))).toBe(true);
    expect(existsSync(join(root, "home", "agents-trash", "abc", "sub", "x.txt"))).toBe(true);
    expect(trash.list().map((e) => e.id)).toEqual(["abc"]);
    expect(trash.restore("abc", () => acc)).toEqual({ ok: true });
    expect(readFileSync(file, "utf8")).toContain("abc");
    expect(existsSync(join(file, "..", "abc", "sub", "x.txt"))).toBe(true);
    expect(trash.list()).toEqual([]);
  });

  test("refusals: running, unsafe id, missing file", () => {
    const { trash, make, proj } = setup();
    const file = make("run");
    expect(trash.trash({ id: "run", account: "a", path: file, title: null }, () => true)).toMatchObject({ ok: false, error: "running" });
    expect(existsSync(file)).toBe(true);
    expect(trash.trash({ id: "../x", account: "a", path: file, title: null }, () => false).ok).toBe(false);
    expect(trash.trash({ id: "nofile", account: "a", path: join(proj, "nofile.jsonl"), title: null }, () => false).ok).toBe(false);
  });

  test("restore: exists, gone, noAccount", () => {
    const { root, acc, trash, make } = setup();
    const file = make("s1");
    trash.trash({ id: "s1", account: "a", path: file, title: null }, () => false);
    writeFileSync(file, "new");
    expect(trash.restore("s1", () => acc)).toEqual({ ok: false, error: "exists" });
    expect(readFileSync(file, "utf8")).toBe("new");
    expect(trash.restore("s1", () => undefined)).toEqual({ ok: false, error: "noAccount" });
    expect(trash.restore("s1", () => join(root, "missing"))).toEqual({ ok: false, error: "noAccount" });
    expect(trash.restore("nope", () => acc)).toEqual({ ok: false, error: "gone" });
    rmSync(join(root, "home", "agents-trash", "s1.jsonl"));
    expect(trash.restore("s1", () => acc)).toEqual({ ok: false, error: "gone" });
  });

  test("purge by retention, empty returns the count", () => {
    const { trash, make, tick, proj } = setup();
    trash.trash({ id: "old", account: "a", path: make("old"), title: null }, () => false);
    tick(10 * 86_400_000);
    trash.trash({ id: "new", account: "a", path: make("new"), title: null }, () => false);
    expect(trash.list().map((e) => e.id)).toEqual(["new", "old"]);
    tick(1000);
    expect(trash.purge(7)).toBe(1);
    expect(trash.list().map((e) => e.id)).toEqual(["new"]);
    expect(existsSync(join(proj, "old.jsonl"))).toBe(false);
    expect(trash.empty()).toEqual({ ok: true, count: 1 });
    expect(trash.list()).toEqual([]);
  });
});
