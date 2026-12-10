// g13: agents-index Worker side: spool ingest, usage checks, timesheet scanner, watchers, Worker entry.
// Spec: agents.md L135-147 (spool records), L148-157 (limits), L174-182 (§ Timesheet scanner), L213-225 (triggers, 2 s burst reconcile);
// dashboard.md L198-207 (§ Timesheet, § Hours: slot rule, replace per (file, day), never touch `import`);
// lifecycle.md L128-131 (§ Daily maintenance: backup in the Worker), L132-135; spikes.md L117-130 (S7: chunk 100, Worker writes).
// Code lives in ../indexer/ (spool, checks, timesheet, copilot, watch, worker); this file is the exported surface.
export { ingestSpool, spoolDir, SPOOL_MAX_BYTES, type SpoolResult } from "../indexer/spool";
export { runChecks } from "../indexer/checks";
export { writeTimesheetSlots, scanTimesheet, subagentFilesOf, type SlotMemory } from "../indexer/timesheet";
export { scanCopilot, parseSimpleYaml } from "../indexer/copilot";
export {
  BURST_EVENTS,
  BURST_RECONCILE_MS,
  DEBOUNCE_MS,
  RECONCILE_MS,
  createIndexWatch,
  createFoldedRunner,
  type IndexWatch,
  type IndexWatchDeps,
} from "../indexer/watch";
export { createWorkerCore, type WorkerCoreDeps } from "../indexer/worker";
