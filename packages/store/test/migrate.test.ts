import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DbNewer, DbUnreadable, type Migration } from "@kedalion/core/ports";
import { createStore, migrate, openStoreDb, userVersion } from "../src";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kd-store-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const m1: Migration = { owner: "core", up: (db) => db.exec("create table a (x integer)") };
const m2: Migration = { owner: "agents", up: (db) => db.exec("create table b (x integer)") };
const bad: Migration = {
  owner: "bad",
  up: (db) => {
    db.exec("create table c (x integer)");
    throw new Error("boom");
  },
};

describe("migrate", () => {
  test("applies in order and sets user_version", () => {
    const order: string[] = [];
    const list: Migration[] = [m1, m2].map((m) => ({ owner: m.owner, up: (db) => (order.push(m.owner), m.up(db)) }));
    const db = openStoreDb(join(home, "k.db"));
    migrate(db, list, { beforePending: () => order.push("backup") });
    expect(order).toEqual(["core", "agents"]);
    expect(userVersion(db)).toBe(2);
    migrate(db, list, { beforePending: () => order.push("backup") });
    expect(order).toEqual(["core", "agents"]);
    db.close();
  });

  test("a failing migration rolls back, keeps earlier ones and stops", () => {
    const db = openStoreDb(join(home, "k.db"));
    expect(() => migrate(db, [m1, bad, m2], { beforePending: () => {} })).toThrow("Migration 2 of bad failed: boom");
    expect(userVersion(db)).toBe(1);
    expect(db.get("select name from sqlite_master where name = 'c'")).toBeUndefined();
    expect(db.get("select name from sqlite_master where name = 'a'")).toBeDefined();
    db.close();
  });

  test("a newer db throws DbNewer in migrate and open", () => {
    const file = join(home, "k.db");
    const db = openStoreDb(file);
    migrate(db, [m1, m2], { beforePending: () => {} });
    expect(() => migrate(db, [m1], { beforePending: () => {} })).toThrow(DbNewer);
    db.close();
    expect(() => openStoreDb(file, 1)).toThrow(DbNewer);
  });

  test("a file that is not a database throws DbUnreadable", () => {
    const file = join(home, "k.db");
    writeFileSync(file, "this is not a database, just text ".repeat(50));
    expect(() => openStoreDb(file)).toThrow(DbUnreadable);
  });

  test("beforePending runs only for an existing db and a failure stops", () => {
    const db = openStoreDb(join(home, "k.db"));
    const calls: number[] = [];
    migrate(db, [m1], { beforePending: (v) => calls.push(v) });
    expect(calls).toEqual([]);
    expect(() =>
      migrate(db, [m1, m2], {
        beforePending: (v) => {
          calls.push(v);
          throw new Error("backup failed");
        },
      }),
    ).toThrow("backup failed");
    expect(calls).toEqual([1]);
    expect(userVersion(db)).toBe(1);
    db.close();
  });

  test("pre-migration backup is written once per version; retries replace it", () => {
    const store = createStore({ home, knownVersion: 3, now: () => new Date(Date.UTC(2026, 11, 9, 10, 0, 0)) });
    const db = store.open(join(home, "kedalion.db"));
    store.migrate(db, [m1], { beforePending: (v) => store.backupBeforeMigration(db, v) });
    expect(existsSync(join(home, "backups"))).toBe(false);
    let later = 1;
    const list = [m1, bad];
    for (let i = 0; i < 3; i++) {
      const s = createStore({ home, knownVersion: 3, now: () => new Date(Date.UTC(2026, 11, 9, 10, 0, later++)) });
      expect(() => s.migrate(db, list, { beforePending: (v) => s.backupBeforeMigration(db, v) })).toThrow();
    }
    const folders = readdirSync(join(home, "backups"));
    expect(folders).toHaveLength(1);
    expect(folders[0]).toMatch(/^20261209-100003-pre-v1$/);
    db.close();
  });
});
