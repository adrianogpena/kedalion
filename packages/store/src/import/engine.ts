// g12: pending mark, attempts, stable reads, content hashes, one transaction per source, the report.
// Spec: import.md L14-32 (rules), L140-160 (cutover: trigger, --final, --force); lifecycle.md L24 (step 5); app.md L321-327 (import command).
import type { Db } from "@kedalion/core/ports";
import { notImplemented, type ImportOptions, type ImportReport } from "./types";

export interface ImportState {
  pending: boolean;
  attempts: number;
  from?: string;
  /** The pending run is the final one. */
  markFinal: boolean;
  /** A final run already succeeded. */
  final: boolean;
}

export const IMPORT_ATTEMPTS_MAX = 2;

/** Reads `import.*` from `app_state`; a db without the table reads as nothing pending. */
export function importState(_db: Db): ImportState {
  return notImplemented("g12");
}

/** `bun run import`: marks a run pending and resets the attempts. Refuses (returns the message) after a final run without `force`. */
export function markImport(_db: Db, _opts: { from?: string; final?: boolean; force?: boolean }): { ok: true } | { ok: false; message: string } {
  return notImplemented("g12");
}

/** Boot step `importer`: runs the pending import, or returns why it did not run. */
export function runPendingImport(_opts: ImportOptions): Promise<{ ran: true; report: ImportReport } | { ran: false; reason: "none" | "attempts" }> {
  return notImplemented("g12");
}
