// g7: candidates, effect report, eval helpers, frames, decoders. Spec: browser.md L34-63 (§ Tool mechanics: frames L41, evaluation L45,
// locators L47-54, actionability, effect report L56-62), L267-276 (RPC decoder, compact URL, static types).
// OLD: kedalion/packages/view-browser/src/server/mcp/candidates.ts, effects.ts, page-util.ts (withTimeout, resolveFrame, describeEval, runtimeEval),
// kedalion/packages/view-browser/src/ops.ts (+ ops.test.ts).
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g37-browser-page.md (Steps 3-4). decoders must stay node-free (the web view imports it in P4).
import type { CdpSession } from "@kedalion/cdp";
import { notImplemented } from "../skeleton";
import type { FrameRef } from "../types";

export interface Candidate {
  ref: string;
  desc: string;
  texts: string[];
  href?: string;
}
export type MatchTier = "exact" | "contains";
export function matchCandidates(_query: string, _cands: Candidate[]): { tier: MatchTier; hits: Candidate[] } | null {
  return notImplemented("g7");
}
export function ambiguousMessage(_query: string, _tier: MatchTier, _hits: { ref: string; desc: string }[]): string {
  return notImplemented("g7");
}
export function notFoundMessage(_query: string, _scope?: string): string {
  return notImplemented("g7");
}

export interface Effect {
  focus?: { desc: string; value: string };
  appeared: string[];
  disappeared: string[];
  requests: number;
  consoleErrors: string[];
  newTabs: { id: string; url: string; active: boolean }[];
  dialog?: { kind: string; message: string };
}
/** Lines after the head line, in spec order. */
export function formatEffect(_e: Effect): string {
  return notImplemented("g7");
}

export const EVAL_TIMEOUT_MS = 10_000;
export function runtimeEval(_session: CdpSession, _expression: string, _opts?: { awaitPromise?: boolean; returnByValue?: boolean; timeoutMs?: number; contextId?: number }): Promise<unknown> {
  return notImplemented("g7");
}
export function describeEval(_r: unknown): { ok: boolean; text: string; value?: unknown } {
  return notImplemented("g7");
}
export function frameLabel(_url: string): string {
  return notImplemented("g7");
}
/** 1-based number or URL part; throws not_found / ambiguous with the frame list. */
export function resolveFrame(_frames: FrameRef[], _ref: string, _tabId: string): FrameRef {
  return notImplemented("g7");
}
