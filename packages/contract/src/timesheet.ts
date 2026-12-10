// Shared by `agents` (owner: its migration creates the table, the indexer Worker writes it)
// and `dashboard` (reads it on main). Spec: dashboard.md § Hours (L202), agents.md § Timesheet scanner (L174-182).

export const TIMESHEET_SLOT_DDL =
  "CREATE TABLE IF NOT EXISTS timesheet_slot (file TEXT NOT NULL, source TEXT NOT NULL, ts_minute INTEGER NOT NULL, " +
  "ticket TEXT NOT NULL DEFAULT '', minutes INTEGER NULL, session_path TEXT NULL, UNIQUE (file, ts_minute, ticket))";

export type TimesheetSource = "claude" | "copilot" | "import";

export interface TimesheetSlotRow {
  file: string;
  source: TimesheetSource;
  /** Unix time in whole minutes; for `import` rows the local day start in minutes. */
  ts_minute: number;
  /** Raw ticket context of the minute, cut at 200 chars; '' when none. */
  ticket: string;
  /** NULL for scanner rows; imported minutes for `import` rows. */
  minutes: number | null;
  session_path: string | null;
}
