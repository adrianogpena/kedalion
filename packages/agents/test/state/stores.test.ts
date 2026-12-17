import { describe, expect, test } from "bun:test";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations, createLaunchStore, createSessionUserStore } from "../../src/ext/g5";

const TABLES = [
  "session_user", "launch", "folder", "folder_item", "trash", "agents_project", "account_pref", "budget", "calibration",
  "other_usage", "session", "usage_message", "usage_day", "usage_limit_sample", "budget_fired", "limit_fired", "fx_updates", "timesheet_slot",
];

function fresh() {
  const db = openDb(":memory:");
  for (const m of agentsMigrations) m.up(db);
  return db;
}

describe("migration", () => {
  test("creates every table and a second run is a no-op", () => {
    const db = fresh();
    for (const m of agentsMigrations) m.up(db);
    const names = db.all<{ name: string }>("select name from sqlite_master where type = 'table'").map((r) => r.name);
    for (const t of TABLES) expect(names).toContain(t);
    db.run("insert into fx_updates (pair, at, value, live) values ('EUR/USD', 1, 1.1, 1)");
    for (const m of agentsMigrations) m.up(db);
    expect(db.get<{ n: number }>("select count(*) as n from fx_updates")!.n).toBe(1);
  });
  test("budget scope is unique", () => {
    const db = fresh();
    const ins = () => db.run("insert into budget (id, account, amount, currency, period) values (?, 'a', 1, 'EUR', 'day')", [Math.random().toString()]);
    ins();
    expect(ins).toThrow();
  });
});

describe("session user store", () => {
  test("pin cycle, name trim, archived", () => {
    const s = createSessionUserStore(fresh());
    expect(s.patch({ id: "abc", pinned: "cycle" }).pinned).toBe("top");
    expect(s.patch({ id: "abc", pinned: "cycle" }).pinned).toBe("bottom");
    expect(s.patch({ id: "abc", pinned: "cycle" }).pinned).toBeNull();
    expect(s.patch({ id: "abc", name: "  hi  " }).name).toBe("hi");
    expect(s.patch({ id: "abc", name: "x".repeat(300) }).name).toHaveLength(200);
    expect(s.patch({ id: "abc", name: "  " }).name).toBeNull();
    expect(s.patch({ id: "abc", archived: false }).archived).toBe(0);
    expect(s.patch({ id: "abc", archived: true }).archived).toBe(1);
  });
  test("rejects bad ids", () => {
    const s = createSessionUserStore(fresh());
    expect(() => s.patch({ id: "../x", name: "a" })).toThrow();
    expect(() => s.patch({ id: "a..b", name: "a" })).toThrow();
    expect(() => s.patch({ id: "", name: "a" })).toThrow();
  });
  test("stamps, seen, dropMarks, snapshot", () => {
    const s = createSessionUserStore(fresh());
    s.stampDone("a", 5);
    s.stampError("a", 6);
    s.setSeen("a", 5);
    expect(s.get("a")).toMatchObject({ doneAt: 5, errorAt: 6, seen: 5, snapshot: null });
    s.clearStamps("a", "done");
    expect(s.get("a")).toMatchObject({ doneAt: null, errorAt: 6 });
    s.setSeen("a", null);
    expect(s.get("a")!.seen).toBeNull();
    s.snapshot("a", { title: "t", firstPrompt: "p", project: "pr", cwd: "/c" });
    expect(s.get("a")!.snapshot).toEqual({ title: "t", firstPrompt: "p", project: "pr", cwd: "/c" });
    s.dropMarks("a");
    expect(s.get("a")).toMatchObject({ doneAt: null, errorAt: null, seen: null });
  });
  test("autoArchive archives only old stopped never-touched sessions", () => {
    const s = createSessionUserStore(fresh());
    const now = 100 * 86400000;
    s.patch({ id: "touched", archived: false });
    const out = s.autoArchive(
      [
        { id: "old", status: "stopped", updatedAt: now - 8 * 86400000 },
        { id: "new", status: "stopped", updatedAt: now - 86400000 },
        { id: "busy", status: "running", updatedAt: 0 },
        { id: "touched", status: "stopped", updatedAt: 0 },
      ],
      now,
    );
    expect(out).toEqual(["old"]);
    expect(s.get("old")!.archived).toBe(1);
    expect(s.get("touched")!.archived).toBe(0);
  });
  test("autoArchive keeps the newest unarchived session of each project", () => {
    const s = createSessionUserStore(fresh());
    const now = 100 * 86400000;
    const out = s.autoArchive(
      [
        { id: "a1", project: "a", status: "stopped", updatedAt: now - 30 * 86400000 },
        { id: "a2", project: "a", status: "stopped", updatedAt: now - 20 * 86400000 },
        { id: "b1", project: "b", status: "stopped", updatedAt: now - 30 * 86400000 },
        { id: "b0", project: "b", status: "stopped", updatedAt: now - 40 * 86400000, archived: true },
      ],
      now,
    );
    expect(out).toEqual(["a1"]);
  });
  test("pruneMarks drops marks of missing sessions without snapshot", () => {
    const s = createSessionUserStore(fresh());
    s.stampDone("gone", 1);
    s.stampDone("kept", 1);
    s.stampDone("snap", 1);
    s.snapshot("snap", { title: null, firstPrompt: null, project: null, cwd: null });
    expect(s.pruneMarks(new Set(["kept"]))).toBe(1);
    expect(s.get("gone")!.doneAt).toBeNull();
    expect(s.get("kept")!.doneAt).toBe(1);
    expect(s.get("snap")!.doneAt).toBe(1);
  });
});

describe("launch store", () => {
  test("insert, bind, end, purge, replaceSession", () => {
    const l = createLaunchStore(fresh());
    l.insert({ id: "L1", account: "a", claudeSessionId: "s1", cwd: "/w", startedAt: 10 });
    expect(l.get("L1")).toMatchObject({ claudeSessionId: "s1", pid: null, endedAt: null });
    l.bind("L1", { claudeSessionId: "s2", pid: 42 });
    expect(l.get("L1")).toMatchObject({ claudeSessionId: "s2", pid: 42 });
    l.end("L1", "stop", 100);
    l.end("L1", "exit", 200);
    expect(l.get("L1")).toMatchObject({ endedAt: 100, endReason: "stop", pid: null });
    l.replaceSession("L1", "s3");
    expect(l.get("L1")).toMatchObject({ claudeSessionId: "s3", endedAt: null, endReason: null });
    l.end("L1", "exit", 100);
    expect(l.list()).toHaveLength(1);
    expect(l.purge(50, 1000)).toBe(1);
    expect(l.list()).toHaveLength(0);
  });
});
