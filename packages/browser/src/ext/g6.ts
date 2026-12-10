// g6: in-page library, injection, snapshot rendering. Spec: browser.md L267-276 (§ In-page script and decoders: refs, clickable, fields,
// main content, loadLazy, fold), L92-101 (§ Reading tools: browser_snapshot row, budget order).
// OLD: kedalion/packages/view-browser/src/server/mcp/page-lib.ts (526 lines, PAGE_LIB v6), snapshot.ts (+ test).
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g37-browser-page.md (Steps 1-2).
import type { CdpSession } from "@kedalion/cdp";
import { notImplemented } from "../skeleton";

export const PAGE_LIB_VERSION = 6;

/** The in-page library as one JS expression that returns `window.__kd` (a string, not bundled TS). */
export function pageLibSource(): string {
  return notImplemented("g6");
}
/** `Page.addScriptToEvaluateOnNewDocument {source, runImmediately}`; returns the script identifier. */
export function installPageLib(_session: CdpSession): Promise<string> {
  return notImplemented("g6");
}
/** Evaluates `body` with `kd` bound to the library; JSON round trip of the value. */
export function callKd<T>(_session: CdpSession, _body: string, _opts?: { timeoutMs?: number; frameContextId?: number }): Promise<T> {
  return notImplemented("g6");
}

export interface PageSnapshot {
  title: string;
  url: string;
  [k: string]: unknown;
}
export interface RenderOptions {
  maxChars: number;
  section?: string;
  limit?: number;
  offset?: number;
  minRows?: number;
}
export function renderSnapshot(_s: PageSnapshot, _opts: RenderOptions): string {
  return notImplemented("g6");
}
/** 200..19000, default 8000. */
export function clampMaxChars(_n?: number): number {
  return notImplemented("g6");
}
