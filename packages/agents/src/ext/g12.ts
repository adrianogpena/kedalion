// g12: agents-index Worker, main side and scan: protocol helpers, controller (start/restart policy), session scan, ledger.
// Spec: agents.md L23-40 (§ Transcript discovery: scan limit, duplicate ids), L86-108 (§ Tables: session cache, ledger),
// L168-173 (ledger rule: first file seen wins), L213-225 (§ Refresh loop: triggers);
// lifecycle.md L104-118 (§ Writers), L132-135 (§ Indexer Worker failure: 3 failures in 60 s = down, toast text).
// Pattern: C:/Users/dipe/Documents/Apps/kedalion-spikes/s7/worker.ts (chunk 100: parse, one transaction, yield).
// OLD: kedalion/packages/view-agents/src/server/discovery.ts L316-425 (createSessionScanner), usage-breakdown.ts L138-166 (recordsOf).
import type { Db } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { MainToWorker, WorkerToMain } from "../types";

export const CHUNK_FILES = 100;

export interface WorkerLike {
  postMessage(msg: MainToWorker): void;
  onmessage: ((ev: { data: WorkerToMain }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  terminate(): void;
}

export interface Indexer {
  start(init: Extract<MainToWorker, { type: "init" }>): void;
  post(msg: MainToWorker): void;
  onMessage(cb: (msg: WorkerToMain) => void): () => void;
  /** True after 3 failures within 60 s (stays down until restart of the app). */
  down(): boolean;
  stop(): Promise<void>;
}

export function createIndexer(_deps: { makeWorker?: () => WorkerLike; now?: () => number; onDown?: () => void }): Indexer {
  return notImplemented("g12");
}

export interface ScanResult {
  changedFiles: number;
  vanished: number;
  complete: boolean;
}

/** One scan over every account: only files whose (mtime, size) changed are parsed; chunks of CHUNK_FILES, one transaction each. */
export async function runScan(
  _db: Db,
  _opts: { accounts: { id: string; dir: string }[]; projects: { path: string }[]; quick: boolean; limit?: number; keep?: ReadonlySet<string>; now(): number },
): Promise<ScanResult> {
  return notImplemented("g12");
}

/** Ledger upsert for one file's messages (`usage_message`, `usage_day` by delta). Runs inside the caller's transaction. */
export function writeLedger(_db: Db, _file: string, _sessionId: string, _account: string, _records: unknown[], _now: number): void {
  notImplemented("g12");
}
