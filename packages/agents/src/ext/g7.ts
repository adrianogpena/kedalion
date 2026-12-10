// g7: the one trace normaliser (replaces OLD server/chat/normalize.ts), classify, shell files, extras, subagents, trace cache.
// Spec: agents.md L286-292 (§ Insight server side), L315-323 (§ Not ported); agents-transcript.md L18-46 (§ Views, § Behaviour: what the steps feed).
// OLD: kedalion/packages/view-agents/src/server/trace.ts (parseTrace L116-236, readTraceFull L241), trace-extras.ts,
// subagents.ts, classify.ts, shell-files.ts and tests; types protocol.ts L355-575.
import { notImplemented } from "../skeleton";
import type { TailParser } from "./g6";

export interface TraceStep {
  kind: "user" | "assistant" | "tool" | "thinking";
  label: string;
  [field: string]: unknown;
}

export interface SubagentInfo {
  agentId: string;
  runId?: string;
  label: string;
  status: "running" | "done" | "failed" | "stopped";
  prompt: string;
  result: string | null;
  [field: string]: unknown;
}

export type CostOf = (model: string, tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }) =>
  { input: number; output: number; cacheRead: number; cacheWrite: number } | undefined;

export interface TraceParser extends TailParser {
  steps(): TraceStep[];
  cwd(): string | undefined;
}

export function createTraceParser(_opts?: { windowOf?: (model: string) => number | undefined; costOf?: CostOf }): TraceParser {
  return notImplemented("g7");
}

export function parseTrace(_jsonl: string, _opts?: { costOf?: CostOf }): TraceStep[] {
  return notImplemented("g7");
}

export function readTraceFull(_file: string, _opts?: { costOf?: CostOf }): { steps: TraceStep[]; cwd?: string } {
  return notImplemented("g7");
}

export function subagentsOf(_sessionFile: string, _opts: { sessionRunning: boolean }): SubagentInfo[] {
  return notImplemented("g7");
}

export function subagentFile(_sessionFile: string, _agentId: string, _runId?: string): string | null {
  return notImplemented("g7");
}

export interface TraceCache {
  get(path: string, opts?: { costOf?: CostOf }): { steps: TraceStep[]; cwd?: string };
}

export function createTraceCache(_maxBytes?: number): TraceCache {
  return notImplemented("g7");
}
