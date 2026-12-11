import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, openReadOnly } from "@kedalion/platform/sqlite";
import { FINAL_RAN_TEXT, FROM_TEXT, RUNNING_TEXT, parseImportArgs, runImportCommand, type ImportCommandDeps } from "../src/import";

const homes: string[] = [];
afterEach(() => {
  while (homes.length) rmSync(homes.pop() as string, { recursive: true, force: true });
});

function setup(alive: (pid: number) => boolean = () => false) {
  const home = mkdtempSync(join(tmpdir(), "kd-import-"));
  homes.push(home);
  const out: string[] = [];
  const err: string[] = [];
  const deps: ImportCommandDeps = {
    home,
    readText: (file) => (existsSync(file) ? readFileSync(file, "utf8") : undefined),
    processAlive: alive,
    openDb,
    dbExists: (file) => existsSync(file),
    print: (l) => out.push(l),
    error: (l) => err.push(l),
  };
  const state = () => {
    const db = openReadOnly(join(home, "kedalion.db"));
    try {
      return Object.fromEntries(db.all<{ key: string; value: string }>("select key, value from app_state").map((r) => [String(r.key), String(r.value)]));
    } finally {
      db.close();
    }
  };
  return { home, out, err, deps, state };
}

describe("parseImportArgs", () => {
  test("flags and from", () => {
    expect(parseImportArgs(["--from", "x", "--final", "--force"])).toEqual({ from: "x", final: true, force: true });
    expect(parseImportArgs(["--from"]).error).toBe(FROM_TEXT);
    expect(parseImportArgs(["--nope"]).error).toBeDefined();
  });
});

describe("runImportCommand", () => {
  test("creates the db with migration 1 and marks a pending run", () => {
    const s = setup();
    expect(runImportCommand(["--from", "C:/old"], s.deps)).toBe(0);
    expect(s.state()).toMatchObject({ "import.pending": "1", "import.attempts": "0", "import.from": "C:/old" });
    const db = openReadOnly(join(s.home, "kedalion.db"));
    expect(Number(db.get<{ user_version: number }>("pragma user_version")?.user_version)).toBe(1);
    db.close();
    expect(s.out.length).toBeGreaterThan(0);
  });

  test("refuses while instance.json names a live pid", () => {
    const s = setup((pid) => pid === 4242);
    writeFileSync(join(s.home, "instance.json"), JSON.stringify({ pid: 4242, port: 27699, secret: "x" }));
    expect(runImportCommand([], s.deps)).toBe(1);
    expect(s.err).toEqual([RUNNING_TEXT]);
    expect(existsSync(join(s.home, "kedalion.db"))).toBe(false);
  });

  test("a dead pid does not block", () => {
    const s = setup();
    writeFileSync(join(s.home, "instance.json"), JSON.stringify({ pid: 4242, port: 27699, secret: "x" }));
    expect(runImportCommand(["--final"], s.deps)).toBe(0);
    expect(s.state()["import.pending"]).toBe("final");
  });

  test("refuses after a final run unless forced", () => {
    const s = setup();
    expect(runImportCommand([], s.deps)).toBe(0);
    const db = openDb(join(s.home, "kedalion.db"));
    db.run("insert into app_state (key, value) values ('import.final', 'true')");
    db.close();
    expect(runImportCommand([], s.deps)).toBe(1);
    expect(s.err).toEqual([FINAL_RAN_TEXT]);
    expect(runImportCommand(["--force"], s.deps)).toBe(0);
  });
});
