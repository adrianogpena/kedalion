// g10: steps log (store, wrapper, tools) and site knowledge (notes, extractors, hint).
// Spec: browser.md L164-177 (§ Steps log), L178-232 (§ Site knowledge: which sites L182-190, hint L191-204, notes L205-212,
// extractor L213-224, bookkeeping L225-228). lifecycle.md L53, L87 (step rows on quit/restore).
// OLD: kedalion/packages/view-browser/src/server/mcp/steps.ts, tools-steps.ts, targets.ts.
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g39-browser-tools-act.md (Steps 3-4), g40-browser-tools-content.md (Step 3).
import type { AnyTool, Db } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { BrowserConfig, Caller, PageToolDeps } from "../types";
import type { BrowserStores } from "./g1";

export interface StepLog {
  record(row: { toolCallId: string; caller: string; tool: string; args: unknown; result: string; at: number }): void;
  list(caller: string, opts?: { since?: number; limit?: number }): { id: number; tool: string; args: string; result: string; at: number }[];
  /** Deletes rows whose caller is not in `keep` (restore) or all rows (clean quit). */
  prune(keep?: (caller: string) => boolean): number;
}
export function createStepLog(_db: Db): StepLog {
  return notImplemented("g10");
}
/** Wraps acting tools so each call is recorded (anonymous callers are not recorded). */
export function wrapWithSteps(_tools: AnyTool[], _log: StepLog, _now: () => number): AnyTool[] {
  return notImplemented("g10");
}
/** browser_steps, browser_steps_mark, browser_steps_diff, browser_steps_export. */
export function createStepsTools(_log: StepLog, _deps: PageToolDeps): AnyTool[] {
  return notImplemented("g10");
}
export interface KnowledgeHint {
  hint(caller: Caller, origin: string): string;
}
export function createKnowledgeHint(_stores: BrowserStores, _settings: () => BrowserConfig): KnowledgeHint {
  return notImplemented("g10");
}
/** browser_notes, browser_extractor. */
export function createKnowledgeTools(_stores: BrowserStores, _settings: () => BrowserConfig, _deps: PageToolDeps): AnyTool[] {
  return notImplemented("g10");
}
