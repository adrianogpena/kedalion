// g3: base. Spec: dashboard.md L15 (config cleaning), L47-48 (errors, readLimited), L55-80 (settings), L257 (columns), L261-269 (tables);
// storage.md L12-18. OLD: kedalion/packages/view-grid/src/connections/errors.ts, columns.ts, notify-field.ts. Code goes in ../base/.
import type { AppError, GroupShape } from "@kedalion/contract";
import type { Migration } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { DashboardSettings, PanelConfig, PanelField, SourceCtx } from "../types";

export type SourceErrorCode = "not-configured" | "auth" | "rate-limited" | "offline" | "upstream" | "tool-missing";

/** `AppError` with code `source-<code>`; `params.retryAfterMs` carries the wait of a rate limit. */
export function sourceError(_code: SourceErrorCode, _message: string, _detail?: string, _params?: Record<string, unknown>): AppError {
  return notImplemented("g3");
}
/** "A required tool is not installed: <tool>." */
export function toolMissing(_tool: string): AppError {
  return notImplemented("g3");
}
/** kind invalid, code dashboardInvalid. */
export function dashboardInvalid(_message: string): AppError {
  return notImplemented("g3");
}
/** kind notfound, code dashboardNotFound. */
export function dashboardNotFound(_message: string): AppError {
  return notImplemented("g3");
}
/** kind internal, code dashboardFileError. */
export function dashboardFileError(_message: string): AppError {
  return notImplemented("g3");
}
/** Fetch through `ctx.fetch`: network failure -> offline, non-2xx -> auth, rate-limited or upstream; aborts pass through. */
export function sourceFetch(_ctx: Pick<SourceCtx, "fetch" | "signal" | "now">, _url: string, _init?: RequestInit): Promise<Response> {
  return notImplemented("g3");
}
/** Reads in chunks, cancels at the cap. */
export function readLimited(_res: Response, _maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  return notImplemented("g3");
}
/** Generic cleaning of a raw config; never throws. */
export function cleanConfig(_fields: readonly PanelField[], _raw: unknown): PanelConfig {
  return notImplemented("g3");
}
/** The `notify` boolean field of a kind. */
export function notifyField(_defaultOn: boolean, _aliases?: readonly string[]): PanelField {
  return notImplemented("g3");
}
/** The `ticketPattern` field (<=200, default `[A-Z][A-Z0-9]+-\d+`); an invalid regex reads as the default. */
export function ticketPatternField(): PanelField {
  return notImplemented("g3");
}
export function isHttpUrl(_text: string): boolean {
  return notImplemented("g3");
}
/** Migration 1 of `dashboard`: exactly `DASHBOARD_TABLES`, plus the example note template. */
export function dashboardMigrations(): Migration[] {
  return notImplemented("g3");
}
export function dashboardSettings(): GroupShape {
  return notImplemented("g3");
}
export function readDashboardSettings(_config: Record<string, unknown>): DashboardSettings {
  return notImplemented("g3");
}
