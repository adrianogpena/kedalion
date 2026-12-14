import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db, SwapResult } from "@kedalion/core/ports";
import { openDb } from "@kedalion/platform/sqlite";
import { checkBackupFolder, restorePendingDir, VAULT_FILE } from "./backup";

export const RESTORE_UNREADABLE = "The backup to restore could not be read; nothing was changed.";

export const RESTORED = "Backup restored.";

export interface SwapOptions {
  /** The number of migrations this build knows. */
  knownVersion: number;
  now?: () => number;
}

/** `notice` is the toast text after a swap, or when an invalid folder was skipped (not a start error). */
export type SwapOutcome = SwapResult & { notice?: string };

function tableExists(db: Db, name: string): boolean {
  return db.get("select 1 as x from sqlite_master where type = 'table' and name = ?", [name]) !== undefined;
}

/** The restored db counts as clean, holds no runtime state, no pending import and no open launches. */
function prepareDb(file: string, now: number): void {
  const db = openDb(file);
  try {
    db.transaction(() => {
      if (tableExists(db, "app_state")) {
        const sql = "insert into app_state (key, value) values (?, ?) on conflict(key) do update set value = excluded.value";
        db.run(sql, ["shutdown.clean", "true"]);
        db.run(sql, ["unclean_count", "0"]);
        db.run("delete from app_state where key in ('import.pending', 'import.attempts', 'import.from')");
      }
      if (tableExists(db, "runtime_state")) db.exec("delete from runtime_state");
      if (tableExists(db, "launch")) {
        db.run("update launch set ended_at = ?, end_reason = 'crash' where ended_at is null", [now]);
      }
    });
    db.exec("pragma journal_mode = delete");
  } finally {
    db.close();
  }
}

/** Renames an existing target to its `.before-restore` name (replacing an older copy). */
function setAside(target: string): void {
  if (!existsSync(target)) return;
  const old = `${target}.before-restore`;
  rmSync(old, { recursive: true, force: true });
  renameSync(target, old);
}

/**
 * Lifecycle step 1: swaps `restore.pending/` into place before the db is opened. The folder is checked once;
 * a folder holding the `started` marker is the rest of an interrupted swap and is not checked again. Each part
 * is moved (never copied), so a rerun skips the parts already moved.
 */
export function swapRestorePending(home: string, opts: SwapOptions): SwapOutcome {
  const pending = restorePendingDir(home);
  if (!existsSync(pending)) return { swapped: false };
  const marker = join(pending, "started");
  try {
    if (!existsSync(marker)) {
      if (checkBackupFolder(pending, opts.knownVersion) !== "ok") {
        rmSync(pending, { recursive: true, force: true });
        return { swapped: false, notice: RESTORE_UNREADABLE };
      }
      writeFileSync(marker, "");
    }
    const pendingDb = join(pending, "kedalion.db");
    if (existsSync(pendingDb)) prepareDb(pendingDb, (opts.now ?? Date.now)());

    if (existsSync(pendingDb)) {
      const target = join(home, "kedalion.db");
      setAside(target);
      for (const ext of ["-wal", "-shm"]) rmSync(`${target}${ext}`, { force: true });
      renameSync(pendingDb, target);
    }
    for (const ext of ["-wal", "-shm"]) rmSync(`${pendingDb}${ext}`, { force: true });

    for (const name of ["config.json", "tickets"]) {
      const part = join(pending, name);
      if (!existsSync(part)) continue;
      setAside(join(home, name));
      renameSync(part, join(home, name));
    }

    const vault = join(pending, VAULT_FILE);
    if (existsSync(vault)) {
      const dir = join(home, "restore.vault");
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      renameSync(vault, join(dir, VAULT_FILE));
    }
    rmSync(pending, { recursive: true, force: true });
    return { swapped: true, notice: RESTORED };
  } catch (err) {
    return { swapped: false, error: err instanceof Error ? err.message : String(err) };
  }
}
