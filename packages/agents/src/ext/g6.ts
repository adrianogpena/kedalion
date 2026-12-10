// g6: transcript discovery and parse, token tally, cache state, agents pending, project match, tail, last response.
// Spec: agents.md L23-40 (§ Transcript discovery and parse), L41-48 (§ Token tally), L226-243 (§ Actions: preview, lastResponse).
// OLD: kedalion/packages/view-agents/src/server/discovery.ts (realPrompt L49, encode/decodeFolderName L87-105,
// parseTranscript L106-152, tally L153-243, contextPercentOf L244, cacheStateOf L258, agentsPendingOf L289,
// createSessionScanner L316-425, matchProject L426-447), tail.ts, last-response.ts and their tests.
import { notImplemented } from "../skeleton";
import type { CacheState, SessionRow } from "../types";

export function encodeFolderName(_cwd: string): string {
  return notImplemented("g6");
}

export function decodeFolderName(_name: string): string {
  return notImplemented("g6");
}

/** Head/tail (64 KB each) facts of one transcript file. */
export function parseTranscript(_file: string, _stat: { size: number; mtime: number }): Omit<SessionRow, "account" | "offset" | "tokens" | "agentsPending" | "cacheState" | "project"> {
  return notImplemented("g6");
}

export function listTranscripts(_accountDir: string, _opts?: { limit?: number; keep?: ReadonlySet<string> }): { id: string; path: string; size: number; mtime: number }[] {
  return notImplemented("g6");
}

export interface Tally {
  offset: number;
  tokens: number;
  seen: Record<string, number>;
}

/** Incremental token tally: 1 MB chunks from the stored offset, complete lines only; a shrunk file restarts. */
export function updateTally(_file: string, _size: number, _prev: Tally | null): Tally {
  return notImplemented("g6");
}

export function contextPercentOf(_model: string | null, _used: number, _statuslineWindow?: number): number | null {
  return notImplemented("g6");
}

export function cacheStateOf(_file: string, _size: number): CacheState | null {
  return notImplemented("g6");
}

export function agentsPendingOf(_file: string, _size: number): number | null {
  return notImplemented("g6");
}

export function matchProject(_cwd: string, _projects: readonly { path: string }[]): string | null {
  return notImplemented("g6");
}

export interface TailParser {
  push(line: string): void;
  steps(): unknown[];
}

export interface Tailer {
  stop(): void;
}

export function createTailer(_path: string, _opts: { parser: () => TailParser; onSteps(steps: unknown[]): void; pollMs?: number }): Tailer {
  return notImplemented("g6");
}

export function lastResponse(_file: string): string | null {
  return notImplemented("g6");
}
