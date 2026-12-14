import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import {
  RESTORE_UNREADABLE,
  WrongPassphrase,
  createBackup,
  decryptVault,
  listBackups,
  migrate,
  openStoreDb,
  rotate,
  stageRestore,
  swapRestorePending,
  validateBackup,
} from "../src";
import type { Db, Migration } from "@kedalion/core/ports";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kd-backup-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const migrations: Migration[] = [
  {
    owner: "core",
    up: (db) => {
      db.exec("create table app_state (key text primary key, value text)");
      db.exec("create table runtime_state (key text primary key, value text)");
      db.exec("create table launch (id text primary key, ended_at integer, end_reason text)");
    },
  },
];

function liveDb(): Db {
  const db = openStoreDb(join(home, "kedalion.db"));
  migrate(db, migrations, { beforePending: () => {} });
  return db;
}

let tick = 0;
const clock = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));

describe("backup", () => {
  test("creates folder with db, config and tickets; runtime_state cleared in the copy only", () => {
    const db = liveDb();
    db.run("insert into runtime_state values ('a', '1')");
    db.run("insert into app_state values ('k', 'v')");
    writeFileSync(join(home, "config.json"), '{"a":1}');
    mkdirSync(join(home, "tickets"));
    writeFileSync(join(home, "tickets", "n.md"), "note");
    const r = createBackup(db, { home, now: () => new Date(Date.UTC(2026, 11, 9, 16, 15, 0)) });
    expect(r.id).toBe("20261209-161500");
    expect(readdirSync(r.path).sort()).toEqual(["config.json", "kedalion.db", "tickets"]);
    const copy = openDb(join(r.path, "kedalion.db"));
    expect(copy.all("select * from runtime_state")).toEqual([]);
    expect(copy.get<{ value: string }>("select value from app_state where key = 'k'")?.value).toBe("v");
    copy.close();
    expect(db.all("select * from runtime_state")).toHaveLength(1);
    expect(readdirSync(join(home, "backups")).filter((n) => n.startsWith("."))).toEqual([]);
    db.close();
  });

  test("a name clash gets -2; list is newest first with sizes", () => {
    const db = liveDb();
    const now = () => new Date(Date.UTC(2026, 11, 9, 16, 15, 0));
    createBackup(db, { home, now });
    const second = createBackup(db, { home, now });
    expect(second.id).toBe("20261209-161500-2");
    const list = listBackups(home);
    expect(list.map((b) => b.id)).toEqual(["20261209-161500-2", "20261209-161500"]);
    expect(list[0]?.hasVault).toBe(false);
    expect(list[0]?.createdAt).toBe("2026-12-09T16:15:00.000Z");
    expect(list[0]?.sizeBytes).toBeGreaterThan(0);
    db.close();
  });

  test("a failed backup removes the temp folder and deletes nothing older", () => {
    const db = liveDb();
    const ok = createBackup(db, { home, now: clock });
    db.close();
    const closed = { exec: () => { throw new Error("disk full"); } } as unknown as Db;
    expect(() => createBackup(closed, { home, now: clock })).toThrow("disk full");
    expect(readdirSync(join(home, "backups"))).toEqual([ok.id]);
  });

  test("rotation keeps 7 plain and 3 pre-migration, never a folder with a vault", () => {
    const db = liveDb();
    const vaultOne = createBackup(db, { home, now: clock, vault: { passphrase: "p", entries: [] } });
    for (let i = 0; i < 10; i++) createBackup(db, { home, now: clock });
    for (let i = 0; i < 5; i++) createBackup(db, { home, now: clock, preVersion: i + 10 });
    const names = readdirSync(join(home, "backups"));
    expect(names.filter((n) => n.includes("-pre-v"))).toHaveLength(3);
    expect(names.filter((n) => !n.includes("-pre-v") && n !== vaultOne.id)).toHaveLength(7);
    expect(names).toContain(vaultOne.id);
    expect(rotate(join(home, "backups"))).toEqual([]);
    db.close();
  });

  test("vault export round trip: right passphrase, wrong passphrase, unreadable counted", () => {
    const db = liveDb();
    const r = createBackup(db, {
      home,
      now: clock,
      vault: {
        passphrase: "correct horse",
        entries: [
          { ref: "conn:a", value: "s3cret" },
          { ref: "tok:b", value: "tok" },
          { ref: "bad", value: undefined },
        ],
      },
    });
    expect(r.unreadable).toBe(1);
    expect(listBackups(home)[0]?.hasVault).toBe(true);
    const file = JSON.parse(readFileSync(join(r.path, "vault.kdvault"), "utf8"));
    expect(file).toMatchObject({ version: 1, kdf: "scrypt", N: 32768, r: 8, p: 1 });
    expect(Buffer.from(file.salt, "base64")).toHaveLength(16);
    expect(Buffer.from(file.nonce, "base64")).toHaveLength(12);
    expect(decryptVault(file, "correct horse")).toEqual({ "conn:a": "s3cret", "tok:b": "tok" });
    expect(() => decryptVault(file, "wrong")).toThrow(WrongPassphrase);
    db.close();
  });

  test("validate and stage restore", () => {
    const db = liveDb();
    const r = createBackup(db, { home, now: clock });
    db.close();
    expect(() => validateBackup(home, undefined, 1)).toThrow("Choose a backup.");
    expect(() => validateBackup(home, "../x", 1)).toThrow("This folder is not a valid backup.");
    expect(() => validateBackup(home, "missing", 1)).toThrow("This folder is not a valid backup.");
    expect(() => validateBackup(home, r.id, 0)).toThrow("This backup is from a newer Kedalion.");
    stageRestore(home, r.id, 1);
    expect(existsSync(join(home, "restore.pending", "kedalion.db"))).toBe(true);
  });
});

describe("restore swap", () => {
  function stage(): { backupId: string } {
    const db = liveDb();
    db.run("insert into app_state values ('shutdown.clean', 'false')");
    db.run("insert into app_state values ('import.pending', '1')");
    db.run("insert into app_state values ('import.attempts', '1')");
    db.run("insert into app_state values ('keep', 'yes')");
    db.run("insert into runtime_state values ('r', '1')");
    db.run("insert into launch values ('l1', null, null)");
    writeFileSync(join(home, "config.json"), '{"from":"backup"}');
    mkdirSync(join(home, "tickets"));
    writeFileSync(join(home, "tickets", "n.md"), "backup note");
    const r = createBackup(db, { home, now: clock, vault: { passphrase: "p", entries: [{ ref: "a", value: "b" }] } });
    db.run("update app_state set value = 'current' where key = 'keep'");
    db.close();
    writeFileSync(join(home, "config.json"), '{"from":"current"}');
    writeFileSync(join(home, "tickets", "n.md"), "current note");
    stageRestore(home, r.id, 1);
    return { backupId: r.id };
  }

  const check = () => {
    const db = openDb(join(home, "kedalion.db"));
    const get = (k: string) => db.get<{ value: string }>("select value from app_state where key = ?", [k])?.value;
    const out = {
      keep: get("keep"),
      clean: get("shutdown.clean"),
      count: get("unclean_count"),
      importKeys: db.all("select key from app_state where key like 'import.%'").length,
      runtime: db.all("select * from runtime_state").length,
      launch: db.get<{ ended_at: number; end_reason: string }>("select ended_at, end_reason from launch"),
    };
    db.close();
    return out;
  };

  test("swaps every part, keeps .before-restore copies and deletes the pending folder", () => {
    stage();
    const r = swapRestorePending(home, { knownVersion: 1, now: () => 1234 });
    expect(r).toEqual({ swapped: true, notice: "Backup restored." });
    expect(existsSync(join(home, "restore.pending"))).toBe(false);
    expect(check()).toEqual({
      keep: "yes",
      clean: "true",
      count: "0",
      importKeys: 0,
      runtime: 0,
      launch: { ended_at: 1234, end_reason: "crash" },
    });
    expect(readFileSync(join(home, "config.json"), "utf8")).toBe('{"from":"backup"}');
    expect(readFileSync(join(home, "config.json.before-restore"), "utf8")).toBe('{"from":"current"}');
    expect(readFileSync(join(home, "tickets", "n.md"), "utf8")).toBe("backup note");
    expect(readFileSync(join(home, "tickets.before-restore", "n.md"), "utf8")).toBe("current note");
    expect(existsSync(join(home, "kedalion.db.before-restore"))).toBe(true);
    expect(existsSync(join(home, "restore.vault", "vault.kdvault"))).toBe(true);
  });

  test("an interrupted swap resumes and never puts restored data into a .before-restore copy", () => {
    stage();
    const pending = join(home, "restore.pending");
    writeFileSync(join(pending, "started"), "");
    rmSync(join(home, "config.json.before-restore"), { force: true });
    renameDb();
    const r = swapRestorePending(home, { knownVersion: 0 });
    expect(r.swapped).toBe(true);
    expect(readFileSync(join(home, "config.json"), "utf8")).toBe('{"from":"backup"}');
    expect(readFileSync(join(home, "config.json.before-restore"), "utf8")).toBe('{"from":"current"}');
    const again = swapRestorePending(home, { knownVersion: 1 });
    expect(again).toEqual({ swapped: false });
    expect(readFileSync(join(home, "config.json.before-restore"), "utf8")).toBe('{"from":"current"}');
    expect(check().keep).toBe("yes");
  });

  function renameDb() {
    const { renameSync } = require("node:fs") as typeof import("node:fs");
    renameSync(join(home, "kedalion.db"), join(home, "kedalion.db.before-restore"));
    renameSync(join(home, "restore.pending", "kedalion.db"), join(home, "kedalion.db"));
  }

  test("an invalid folder is skipped, removed and reports the toast text", () => {
    mkdirSync(join(home, "restore.pending"));
    writeFileSync(join(home, "restore.pending", "config.json"), "{}");
    const r = swapRestorePending(home, { knownVersion: 1 });
    expect(r).toEqual({ swapped: false, notice: RESTORE_UNREADABLE });
    expect(existsSync(join(home, "restore.pending"))).toBe(false);
  });

  test("a backup newer than this build is skipped", () => {
    stage();
    const r = swapRestorePending(home, { knownVersion: 0 });
    expect(r.swapped).toBe(false);
    expect(r.notice).toBe(RESTORE_UNREADABLE);
    expect(existsSync(join(home, "restore.pending"))).toBe(false);
    expect(readFileSync(join(home, "config.json"), "utf8")).toBe('{"from":"current"}');
  });

  test("no pending folder does nothing", () => {
    expect(swapRestorePending(home, { knownVersion: 1 })).toEqual({ swapped: false });
  });
});
