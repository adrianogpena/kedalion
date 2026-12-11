import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { coreMigration1 } from "@kedalion/core";
import type { Db } from "@kedalion/core/ports";
import { openDb } from "@kedalion/platform/sqlite";
import type { ImportHelpers, ImportOptions, ImportSource, VaultWriter } from "../../src/import/types";

export interface TempHome {
  home: string;
  /** Writes a file under the home (folders created); objects are stored as JSON. */
  write(rel: string, content: unknown): void;
  cleanup(): void;
}

export function tempHome(prefix = "kd-import-"): TempHome {
  const home = mkdtempSync(join(tmpdir(), prefix));
  return {
    home,
    write(rel, content) {
      const file = join(home, rel);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    },
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}

/** A db in the temp home with core migration 1 applied. */
export function importDb(home: string): Db {
  const db = openDb(join(home, "kedalion.db"));
  coreMigration1.up(db);
  return db;
}

export interface FakeVault extends VaultWriter {
  items: Map<string, string>;
}

export function fakeVault(initial: Record<string, string> = {}): FakeVault {
  const items = new Map(Object.entries(initial));
  return {
    items,
    get: async (ref) => items.get(ref),
    set: async (ref, value) => {
      items.set(ref, value);
    },
  };
}

export function fakeHelpers(): ImportHelpers {
  return {
    parseConfig: (value) => ({ ok: true, value }),
    configKeys: () => [],
    panel: () => undefined,
    approvalHashes: () => [],
  };
}

export function markPending(db: Db, extra: Record<string, string> = {}): void {
  const sql = "insert into app_state (key, value) values (?, ?) on conflict(key) do update set value = excluded.value";
  db.run(sql, ["import.pending", "1"]);
  for (const [k, v] of Object.entries(extra)) db.run(sql, [k, v]);
}

export function importOptions(db: Db, home: string, sources: ImportSource[], extra: Partial<ImportOptions> = {}): ImportOptions {
  return { db, home, vault: fakeVault(), helpers: fakeHelpers(), now: () => 1000, decrypt: () => undefined, sources, ...extra };
}

export function runRows(db: Db): { source: string; hash: string }[] {
  return db.all("select source, hash from import_run order by source, hash");
}
