// g7 owns this file (node-free: imported by the web view in P4). Spec: browser.md L267-276 (RPC decoder, compact URL, static types).
// OLD: kedalion/packages/view-browser/src/ops.ts (+ ops.test.ts).
import { notImplemented } from "./skeleton";

export const STATIC_TYPES: readonly string[] = ["image", "stylesheet", "script", "font", "media", "manifest", "ping", "other"];
export function decodeOperations(_url: string, _body: string | undefined): string[] {
  return notImplemented("g7");
}
export function summarizeRequest(_url: string, _body: string | undefined): string {
  return notImplemented("g7");
}
export function compactUrl(_url: string): string {
  return notImplemented("g7");
}
