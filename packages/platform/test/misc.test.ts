import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, openReadOnly } from "../src/sqlite";
import { which } from "../src/which";
import { glob, globMatch } from "../src/glob";
import { downloads } from "../src/paths";
import { moveToTrash } from "../src/trash";
import { PlatformError } from "../src/vault";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kd-misc-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("sqlite", () => {
  test("pragmas", () => {
    const db = openDb(join(dir, "a.db"));
    expect(db.get<{ journal_mode: string }>("pragma journal_mode")?.journal_mode).toBe("wal");
    expect(db.get<{ timeout: number }>("pragma busy_timeout")?.timeout).toBe(5000);
    expect(db.get<{ foreign_keys: number }>("pragma foreign_keys")?.foreign_keys).toBe(1);
    db.exec("create table t(id integer primary key, v text)");
    expect(db.run("insert into t(v) values (?)", ["a"])).toEqual({ changes: 1, lastInsertRowid: 1 });
    expect(db.transaction(() => db.all<{ v: string }>("select v from t"))).toEqual([{ v: "a" }]);
    expect(db.get("select * from t where id = 9")).toBeUndefined();
    db.close();
  });

  test("read-only returns bigint and refuses writes", () => {
    const file = join(dir, "b.db");
    const w = openDb(file);
    w.exec("create table t(n integer)");
    w.run("insert into t values (?)", [5]);
    w.close();
    const r = openReadOnly(file);
    expect(r.get<{ n: bigint }>("select n from t")?.n).toBe(5n);
    expect(() => r.exec("insert into t values (1)")).toThrow();
    r.close();
  });
});

describe("which", () => {
  test("Windows PATHEXT puts .exe before .cmd", () => {
    writeFileSync(join(dir, "tool.cmd"), "");
    writeFileSync(join(dir, "tool.exe"), "");
    const env = { Path: dir, PATHEXT: ".COM;.CMD;.EXE" };
    expect(which("tool", { platform: "win32", env })).toBe(join(dir, "tool.exe"));
    expect(which("nothing", { platform: "win32", env })).toBeNull();
  });

  test("posix PATH", () => {
    writeFileSync(join(dir, "tool"), "");
    expect(which("tool", { platform: "linux", env: { PATH: dir } })).toBe(join(dir, "tool"));
  });
});

describe("globMatch", () => {
  const table: [string, string, boolean, boolean?][] = [
    ["*.log", "a.log", true],
    ["*.log", "x/y/a.log", true],
    ["*.log", "a.txt", false],
    ["node_modules", "a/node_modules", true],
    ["node_modules", "a/node_modules/x", false],
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/a/b.ts", false],
    ["src/**/*.ts", "src/a.ts", true],
    ["src/**/*.ts", "src/a/b/c.ts", true],
    ["src/**", "src/a/b", true],
    ["**/test", "a/b/test", true],
    ["a?c", "abc", true],
    ["a?c", "ac", false],
    ["a/**/b", "a/b", true],
    ["a/**/b", "a/x/y/b", true],
    ["README.md", "readme.md", true, true],
    ["README.md", "readme.md", false, false],
    ["a.b", "axb", false],
    ["*", "a/b", true],
    ["/a/*.ts", "a/x.ts", true],
    ["/a/*.ts", "z/a/x.ts", false],
  ];
  for (const [p, rel, expected, ic] of table) {
    test(`${p} vs ${rel}`, () => expect(globMatch(p, rel, { ignoreCase: ic ?? false })).toBe(expected));
  }

  test("glob iterates and does not enter a matched folder", async () => {
    mkdirSync(join(dir, "src", "sub"), { recursive: true });
    mkdirSync(join(dir, "node_modules", "p"), { recursive: true });
    writeFileSync(join(dir, "src", "a.ts"), "");
    writeFileSync(join(dir, "src", "sub", "b.ts"), "");
    writeFileSync(join(dir, "node_modules", "p", "c.ts"), "");
    const out: string[] = [];
    for await (const p of glob("src/**/*.ts", dir)) out.push(p);
    expect(out).toEqual(["src/a.ts", "src/sub/b.ts"]);
    const nm: string[] = [];
    for await (const p of glob("node_modules", dir)) nm.push(p);
    expect(nm).toEqual(["node_modules"]);
  });
});

describe("downloads", () => {
  test("posix", () => {
    expect(downloads({ platform: "darwin", home: "/h" })).toBe(join("/h", "Downloads"));
    expect(downloads({ platform: "linux", home: "/h", env: { XDG_DOWNLOAD_DIR: "/d" } })).toBe("/d");
    expect(downloads({ platform: "linux", home: "/nonexistent-home", env: {} })).toBe(join("/nonexistent-home", "Downloads"));
  });
  test.skipIf(process.platform !== "win32")("windows known folder", () => {
    expect(downloads()).toMatch(/Downloads$/i);
  });
});

describe("trash", () => {
  test("stops at first failure and lists moved paths", async () => {
    const moved: string[] = [];
    const trashOne = async (p: string) => {
      if (p === "b") throw new Error("nope");
      moved.push(p);
    };
    const err = await moveToTrash(["a", "b", "c"], { trashOne }).catch((e) => e);
    expect(err).toBeInstanceOf(PlatformError);
    expect(err.code).toBe("trashFailed");
    expect(err.detail).toBe("nope\nMoved: a\nNot moved: b, c");
    expect(moved).toEqual(["a"]);
  });
});
