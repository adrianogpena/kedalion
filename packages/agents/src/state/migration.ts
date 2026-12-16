import type { Db, Migration } from "@kedalion/core";
import { TIMESHEET_SLOT_DDL } from "@kedalion/contract/timesheet";

/** Every table of agents.md § Tables (column types and keys of its Types line). */
/** Context window size the statusline last reported per model id; the newest reading wins. Created on use (`IF NOT EXISTS`), not by a migration, so a database at any version gets it. */
export const MODEL_WINDOW_DDL = `CREATE TABLE IF NOT EXISTS model_window (model TEXT PRIMARY KEY, size INTEGER NOT NULL, ts INTEGER NOT NULL)`;

export const AGENTS_TABLES_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS session_user (
    session_id TEXT PRIMARY KEY, archived INTEGER NULL, seen INTEGER NULL, pinned TEXT NULL, name TEXT NULL,
    title TEXT NULL, first_prompt TEXT NULL, project TEXT NULL, cwd TEXT NULL, snapshot_at INTEGER NULL,
    done_at INTEGER NULL, error_at INTEGER NULL)`,
  `CREATE TABLE IF NOT EXISTS launch (
    id TEXT PRIMARY KEY, account TEXT NOT NULL, claude_session_id TEXT NULL, cwd TEXT NOT NULL,
    started_at INTEGER NOT NULL, ended_at INTEGER NULL, end_reason TEXT NULL, pid INTEGER NULL)`,
  `CREATE TABLE IF NOT EXISTS folder (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS folder_item (
    kind TEXT NOT NULL, key TEXT NOT NULL, folder_id TEXT NULL, parent TEXT NULL, position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (kind, key))`,
  `CREATE INDEX IF NOT EXISTS folder_item_folder ON folder_item (folder_id, position)`,
  `CREATE TABLE IF NOT EXISTS trash (
    id TEXT PRIMARY KEY, account TEXT NOT NULL, title TEXT NULL, original_path TEXT NOT NULL, trashed_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS agents_project (path TEXT PRIMARY KEY, position INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS account_pref (account TEXT PRIMARY KEY, plan_kind TEXT NULL)`,
  `CREATE TABLE IF NOT EXISTS budget (
    id TEXT PRIMARY KEY, account TEXT NOT NULL DEFAULT '', project TEXT NULL, amount REAL NOT NULL, currency TEXT NOT NULL,
    period TEXT NOT NULL, reset_day INTEGER NULL, warn_at REAL NULL, crit_at REAL NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS budget_scope ON budget (account, coalesce(project, ''), period)`,
  `CREATE TABLE IF NOT EXISTS calibration (account TEXT NOT NULL, effective_from TEXT NOT NULL, factor REAL NOT NULL, PRIMARY KEY (account, effective_from))`,
  `CREATE TABLE IF NOT EXISTS other_usage (
    account TEXT NOT NULL, effective_from TEXT NOT NULL, amount REAL NOT NULL, currency TEXT NOT NULL, PRIMARY KEY (account, effective_from))`,
  `CREATE TABLE IF NOT EXISTS session (
    id TEXT NOT NULL, account TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, mtime INTEGER NOT NULL DEFAULT 0,
    offset INTEGER NOT NULL DEFAULT 0, title TEXT NULL, custom_title TEXT NULL, ai_title TEXT NULL, first_prompt TEXT NULL,
    prompt_keys TEXT NULL, cwd TEXT NULL, git_branch TEXT NULL, project TEXT NULL, model TEXT NULL, tokens TEXT NULL,
    agents_pending INTEGER NULL, cache_state TEXT NULL, PRIMARY KEY (id, account))`,
  `CREATE INDEX IF NOT EXISTS session_account_path ON session (account, path)`,
  `CREATE TABLE IF NOT EXISTS usage_message (
    account TEXT NOT NULL, session TEXT NOT NULL, msg_id TEXT NOT NULL, ts INTEGER NOT NULL, project TEXT NULL, model TEXT NULL,
    input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cache_write_5m INTEGER NOT NULL DEFAULT 0,
    cache_write_1h INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (account, msg_id))`,
  `CREATE TABLE IF NOT EXISTS usage_day (
    account TEXT NOT NULL, day TEXT NOT NULL, project TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
    input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cache_write_5m INTEGER NOT NULL DEFAULT 0,
    cache_write_1h INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (account, day, project, model))`,
  `CREATE TABLE IF NOT EXISTS usage_limit_sample (
    account TEXT NOT NULL, ts INTEGER NOT NULL, window TEXT NOT NULL, percent REAL NOT NULL, resets_at INTEGER NULL, email TEXT NULL,
    PRIMARY KEY (account, ts, window))`,
  `CREATE TABLE IF NOT EXISTS budget_fired (budget_id TEXT NOT NULL, cycle_start TEXT NOT NULL, level TEXT NOT NULL, PRIMARY KEY (budget_id, cycle_start, level))`,
  `CREATE TABLE IF NOT EXISTS limit_fired (account TEXT NOT NULL, window TEXT NOT NULL, resets_at INTEGER NOT NULL, PRIMARY KEY (account, window, resets_at))`,
  `CREATE TABLE IF NOT EXISTS fx_updates (pair TEXT NOT NULL, at INTEGER NOT NULL, value REAL NOT NULL, live INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (pair, at))`,
  TIMESHEET_SLOT_DDL,
];

/** Migration 1 of `agents`: every table of agents.md § Tables plus `timesheet_slot`. Idempotent. */
export const agentsMigrations: Migration[] = [
  {
    owner: "agents",
    up(db: Db): void {
      db.transaction(() => {
        for (const ddl of AGENTS_TABLES_DDL) db.exec(ddl);
      });
    },
  },
];
