// g5: migration, session-user and launch stores, pid files, status machine, screen errors, lifecycle/binding.
// Spec: agents.md L49-55 (§ Pid files), L56-71 (§ Status machine), L72-85 (§ Lifecycle and binding),
// L86-108 (§ Tables), L109-115 (§ Session user state), L298-301 (§ Startup positions);
// dashboard.md L202 (timesheet_slot; DDL in @kedalion/contract/timesheet); storage.md L8-25.
// OLD: kedalion/packages/view-agents/src/server/status.ts (scanPidFiles L75-115, mapStatus L120,
// createStatusTracker L145-243), lifecycle.ts, screen-errors.ts, session-state.ts (nextPin L60).
import type { Db, Migration } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { AgentStatus, LaunchRow, PidEntry, SessionSnapshot, SessionUserRow } from "../types";

/** Migration 1 of `agents`: every table of agents.md § Tables plus `timesheet_slot`. */
export const agentsMigrations: Migration[] = [
  {
    owner: "agents",
    up(_db: Db): void {
      notImplemented("g5");
    },
  },
];

export interface SessionUserStore {
  get(id: string): SessionUserRow | undefined;
  patch(p: { id: string; pinned?: "cycle"; name?: string | null; archived?: boolean }): SessionUserRow;
  setSeen(id: string, at: number): void;
  stampDone(id: string, at: number): void;
  stampError(id: string, at: number): void;
  clearStamps(id: string): void;
  dropMarks(oldId: string): void;
  snapshot(id: string, s: SessionSnapshot): void;
  autoArchive(rows: { id: string; status: AgentStatus; updatedAt: number }[], now: number): string[];
  pruneMarks(existingIds: ReadonlySet<string>): number;
}

export function createSessionUserStore(_db: Db): SessionUserStore {
  return notImplemented("g5");
}

export interface LaunchStore {
  insert(row: Omit<LaunchRow, "endedAt" | "endReason" | "pid"> & { pid?: number | null }): void;
  bind(id: string, b: { claudeSessionId: string; pid: number }): void;
  end(id: string, reason: string, at: number): void;
  get(id: string): LaunchRow | undefined;
  list(): LaunchRow[];
  purge(olderThanMs: number, now: number): number;
  replaceSession(id: string, newSessionId: string): void;
}

export function createLaunchStore(_db: Db): LaunchStore {
  return notImplemented("g5");
}

export interface PidDeps {
  processAlive(pid: number): boolean;
  processStartTime(pid: number): string | undefined;
}

export function scanPidFiles(_account: { id: string; dir: string }, _deps: PidDeps): { live: PidEntry[]; stale: PidEntry[] } {
  return notImplemented("g5");
}

export function mapRawStatus(_raw: string | null): { status: AgentStatus; shellOnly: boolean } {
  return notImplemented("g5");
}

export interface StatusTracker {
  evaluate(id: string, input: { raw: AgentStatus; live: boolean; exitCode?: number | null }, now: number): AgentStatus;
  acknowledge(id: string): void;
  markUnread(id: string): void;
  since(id: string, status: AgentStatus, fallback: number): number;
  prune(ids: ReadonlySet<string>): void;
}

export function createStatusTracker(_deps: { sessionUser: SessionUserStore; now(): number }): StatusTracker {
  return notImplemented("g5");
}

export function detectScreenError(_lines: readonly string[]): string | null {
  return notImplemented("g5");
}

export type RestartPlan = { ok: false; error: "external" | "unknownSession" } | { ok: true; sessionId: string; resume: boolean };

export interface Lifecycle {
  bindByPid(entries: readonly PidEntry[], now: number): { adopted: { launchId: string; from: string; to: string }[] };
  onExit(launchId: string, code: number | null, now: number): { status: AgentStatus; reason: string };
  planRestart(p: { known: boolean; external: boolean; sessionId: string; hasTranscript: boolean }, newId: string): RestartPlan;
  cwdProblem(cwd: string): { error: "cwdMissing"; cwd: string } | null;
}

export function createLifecycle(_deps: { launches: LaunchStore; now(): number }): Lifecycle {
  return notImplemented("g5");
}
