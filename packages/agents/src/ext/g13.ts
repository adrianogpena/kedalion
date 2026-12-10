// g13: agents-index Worker side: spool ingest, usage checks, timesheet scanner, watchers, Worker entry.
// Spec: agents.md L135-147 (spool records), L148-157 (limits), L174-182 (§ Timesheet scanner), L213-225 (triggers, 2 s burst reconcile);
// dashboard.md L198-207 (§ Timesheet, § Hours: slot rule, replace per (file, day), never touch `import`);
// lifecycle.md L128-131 (§ Daily maintenance: backup in the Worker), L132-135; spikes.md L117-130 (S7: chunk 100, Worker writes).
// OLD: kedalion/packages/view-grid/src/panels/timesheet/analysis.ts (parseSimpleYaml L94-134, createClaudeScan L135-207,
// copilotRecords L240-261), collect.ts L60-140.
import type { Db } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { Latest, UsageSnapshot, UsageToast } from "../types";

/** R2 of P2a: a watcher batch of more than BURST_EVENTS events gets one extra reconcile BURST_RECONCILE_MS later. */
export const BURST_EVENTS = 1000;
export const BURST_RECONCILE_MS = 2000;

export interface SpoolResult {
  latest: Latest[];
  launchMaps: { launchId: string; sessionId: string; account: string }[];
}

export function ingestSpool(_db: Db, _home: string, _now: number): SpoolResult {
  return notImplemented("g13");
}

export function runChecks(_db: Db, _snap: UsageSnapshot, _now: number): UsageToast[] {
  return notImplemented("g13");
}

/** Writes `timesheet_slot` rows of one file (replace per (file, day); never `source='import'`). Inside the chunk transaction. */
export function writeTimesheetSlots(_db: Db, _file: string, _source: "claude" | "copilot", _sessionPath: string, _lines: readonly string[]): number {
  return notImplemented("g13");
}

export function scanCopilot(_db: Db, _home: string, _now: number): Promise<number> {
  return notImplemented("g13");
}

export interface IndexWatch {
  stop(): void;
}

export function createIndexWatch(_deps: {
  dirs(): string[];
  onTrigger(kind: "change" | "reconcile"): void;
  watch?: (dir: string, cb: (events: number) => void) => () => void;
  setTimer?: (fn: () => void, ms: number) => () => void;
}): IndexWatch {
  return notImplemented("g13");
}
