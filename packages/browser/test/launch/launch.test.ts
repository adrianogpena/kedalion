import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import {
  acquireLock,
  createDeathCounter,
  createSavedTabs,
  killStaleBrowsers,
  releaseLock,
  resolveExecutable,
  sanitiseFileName,
  uniquePath,
} from "../../src/ext/g4";

const tmp = () => mkdtempSync(join(tmpdir(), "kd-g4-"));
const deps = (over: Partial<Parameters<typeof acquireLock>[1]> = {}) => ({
  pid: 100,
  now: () => 5,
  processAlive: () => false,
  processStartTime: () => 1000,
  ...over,
});

describe("profile lock", () => {
  test("creates and releases the lock file", async () => {
    const dir = tmp();
    await acquireLock(dir, deps());
    expect(JSON.parse(readFileSync(join(dir, "kedalion.lock"), "utf8"))).toEqual({ pid: 100, startedAt: 1000 });
    releaseLock(dir);
    expect(existsSync(join(dir, "kedalion.lock"))).toBe(false);
  });

  test("refuses when a live owner with the same start time holds it", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "kedalion.lock"), JSON.stringify({ pid: 7, startedAt: 1000 }));
    const err = await acquireLock(dir, deps({ processAlive: () => true })).catch((e) => e);
    expect(err.code).toBe("browser_unavailable");
    expect(err.message).toBe("The browser profile is in use by another Kedalion; close it and retry.");
  });

  test("replaces a stale lock (dead pid, reused pid, corrupt file)", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "kedalion.lock"), JSON.stringify({ pid: 7, startedAt: 1000 }));
    await acquireLock(dir, deps());
    expect(JSON.parse(readFileSync(join(dir, "kedalion.lock"), "utf8")).pid).toBe(100);
    writeFileSync(join(dir, "kedalion.lock"), JSON.stringify({ pid: 7, startedAt: 1000 }));
    await acquireLock(dir, deps({ processAlive: () => true, processStartTime: (p: number) => (p === 7 ? 2000 : 1000) }));
    writeFileSync(join(dir, "kedalion.lock"), "not json");
    await acquireLock(dir, deps());
  });
});

describe("stale browsers", () => {
  test("kills every process found by the user-data-dir", async () => {
    const killed: number[] = [];
    let sub = "";
    const n = await killStaleBrowsers("P:/prof", {
      find: (s) => ((sub = s), [{ pid: 1 }, { pid: 2 }]),
      kill: async (p) => void killed.push(p),
    });
    expect(n).toBe(2);
    expect(killed).toEqual([1, 2]);
    expect(sub).toBe("--user-data-dir=P:/prof");
  });
});

describe("executable", () => {
  const win = { platform: "win32" as const, exists: () => true, env: {} };
  test("uses an approved setting", () => {
    const keys: string[] = [];
    const r = resolveExecutable("C:\\x\\b.exe", (k) => (keys.push(k), true), win);
    expect(r.exe).toBe("C:\\x\\b.exe");
    expect(keys).toEqual(["browserExecutable:C:\\x\\b.exe"]);
  });
  test("an unapproved setting falls back, none found throws", () => {
    const r = resolveExecutable("C:\\x\\b.exe", () => false, { ...win, env: { ProgramFiles: "C:\\PF" }, exists: (p) => p.includes("msedge.exe") });
    expect(r.exe).toContain("msedge.exe");
    const err = (() => {
      try {
        resolveExecutable("", () => false, { ...win, exists: () => false });
      } catch (e) {
        return e as { code: string; message: string };
      }
    })();
    expect(err?.code).toBe("browser_unavailable");
    expect(err?.message).toBe("No Edge or Chrome browser found");
  });
});

describe("death counter", () => {
  test("gives up on the third death within 60 s", () => {
    let t = 0;
    const c = createDeathCounter(() => t);
    expect(c.died().giveUp).toBe(false);
    t = 20_000;
    expect(c.died().giveUp).toBe(false);
    t = 59_000;
    expect(c.died().giveUp).toBe(true);
  });
  test("old deaths expire and reset clears", () => {
    let t = 0;
    const c = createDeathCounter(() => t);
    c.died();
    t = 30_000;
    c.died();
    t = 70_000;
    expect(c.died().giveUp).toBe(false);
    c.reset();
    t = 71_000;
    expect(c.died().giveUp).toBe(false);
  });
});

describe("saved tabs", () => {
  const mk = () => {
    const db = openDb(":memory:");
    db.exec("create table runtime_state(key text primary key, value text, updated_at integer)");
    return db;
  };
  const state = (url: string) => ({ tabs: [{ url, owner: "user", pinned: null, openedBy: "user" as const }], active: 0 });

  test("debounces, round-trips, upserts and clears", async () => {
    const db = mk();
    const s = createSavedTabs(db, { debounceMs: 20 });
    s.schedule(state("https://a"));
    s.schedule(state("https://b"));
    expect(s.load()).toBeUndefined();
    await new Promise((r) => setTimeout(r, 60));
    expect(s.load()?.tabs[0]?.url).toBe("https://b");
    s.schedule(state("https://c"));
    s.flush();
    expect(s.load()?.tabs[0]?.url).toBe("https://c");
    expect(db.all("select key from runtime_state").length).toBe(1);
    s.schedule(state("https://d"));
    s.clear();
    await new Promise((r) => setTimeout(r, 60));
    expect(s.load()).toBeUndefined();
  });
});

describe("download names", () => {
  test("sanitises forbidden characters and special names", () => {
    expect(sanitiseFileName('a\\b/c:d*e?f"g<h>i|j\u0001k.txt')).toBe("a_b_c_d_e_f_g_h_i_j_k.txt");
    for (const n of ["", ".", ".."]) expect(sanitiseFileName(n)).toMatch(/^[0-9a-f-]{36}$/);
  });
  test("adds (n) before the extension on a clash", () => {
    const dir = tmp();
    expect(uniquePath(dir, "a.txt")).toBe(join(dir, "a.txt"));
    writeFileSync(join(dir, "a.txt"), "");
    expect(uniquePath(dir, "a.txt")).toBe(join(dir, "a (1).txt"));
    writeFileSync(join(dir, "a (1).txt"), "");
    expect(uniquePath(dir, "a.txt")).toBe(join(dir, "a (2).txt"));
    expect(uniquePath(dir, "../x.txt")).toBe(join(dir, ".._x.txt"));
  });
});
