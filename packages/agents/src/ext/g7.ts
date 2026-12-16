// g7: the one trace normaliser (replaces OLD server/chat/normalize.ts), classify, shell files, extras, subagents, trace cache.
// Spec: agents.md L286-292 (§ Insight server side), L315-323 (§ Not ported); agents-transcript.md L18-46 (§ Views, § Behaviour: what the steps feed).
// Code lives in ../trace/; this file is the exported surface.
import { z } from "zod";
import { createCache, TRACE_CACHE_BYTES } from "../trace/cache";
import { createParser, parseTraceText, readTraceFile } from "../trace/parser";
import type { Step as TraceStep } from "../trace/types";
import { subagentFile as subagentFileImpl, subagentsOf as subagentsOfImpl } from "../trace/subagents";
import type { TailParser } from "./g6";

export { areaOf, clean, cleanText, hostOf, redactCredentials, safeUrl, shellArea } from "../trace/classify";
export { mcpLabel, noticeOf, shotUrlOf, userMarker, workflowMeta } from "../trace/extras";
export { shellFileOps } from "../trace/shell-files";
export { parseJournal, summarize } from "../trace/subagents";
export type { TraceArea } from "../trace/types";

export type { TraceStep };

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

export const traceStepSchema = z.looseObject({
  kind: z.enum(["user", "assistant", "tool", "thinking"]),
  label: z.string(),
});

export const subagentInfoSchema = z.looseObject({
  agentId: z.string(),
  runId: z.string().optional(),
  label: z.string(),
  status: z.enum(["running", "done", "failed", "stopped"]),
  prompt: z.string(),
  result: z.string().nullable(),
});

export function createTraceParser(opts?: { windowOf?: (model: string) => number | undefined; costOf?: CostOf }): TraceParser {
  return createParser(opts ?? {});
}

export function parseTrace(jsonl: string, opts?: { costOf?: CostOf; windowOf?: (model: string) => number | undefined }): TraceStep[] {
  return parseTraceText(jsonl, opts ?? {}).steps;
}

export function readTraceFull(file: string, opts?: { costOf?: CostOf; windowOf?: (model: string) => number | undefined }): { steps: TraceStep[]; cwd?: string } {
  return readTraceFile(file, opts ?? {});
}

export function subagentsOf(sessionFile: string, opts: { sessionRunning: boolean; costOf?: CostOf; windowOf?: (model: string) => number | undefined }): SubagentInfo[] {
  return subagentsOfImpl(sessionFile, { sessionRunning: opts.sessionRunning, parse: { costOf: opts.costOf, windowOf: opts.windowOf } });
}

export function subagentFile(sessionFile: string, agentId: string, runId?: string): string | null {
  return subagentFileImpl(sessionFile, agentId, runId);
}

export interface TraceCache {
  get(path: string, opts?: { costOf?: CostOf; windowOf?: (model: string) => number | undefined }): { steps: TraceStep[]; cwd?: string };
}

export function createTraceCache(maxBytes: number = TRACE_CACHE_BYTES): TraceCache {
  return createCache(maxBytes);
}
