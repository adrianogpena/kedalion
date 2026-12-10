// g5: migration, session-user and launch stores, pid files, status machine, screen errors, lifecycle/binding.
// Spec: agents.md L49-55 (§ Pid files), L56-71 (§ Status machine), L72-85 (§ Lifecycle and binding),
// L86-108 (§ Tables), L109-115 (§ Session user state), L298-301 (§ Startup positions);
// dashboard.md L202 (timesheet_slot; DDL in @kedalion/contract/timesheet); storage.md L8-25.
// Implemented in ../state/.
export { agentsMigrations, AGENTS_TABLES_DDL } from "../state/migration";
export { createSessionUserStore, isUserSessionId, nextPin } from "../state/session-user";
export type { SessionUserStore } from "../state/session-user";
export { createLaunchStore } from "../state/launches";
export type { LaunchStore } from "../state/launches";
export { scanPidFiles, mapRawStatus } from "../state/pid-files";
export type { PidDeps } from "../state/pid-files";
export { createStatusTracker, isCleanExit } from "../state/status";
export type { StatusTracker, StatusInput } from "../state/status";
export { detectScreenError } from "../state/screen-errors";
export { createLifecycle, procStartMs, RESUME_BIND_AFTER_MS, RESUME_BIND_UNTIL_MS } from "../state/lifecycle";
export type { Lifecycle, RestartPlan } from "../state/lifecycle";
