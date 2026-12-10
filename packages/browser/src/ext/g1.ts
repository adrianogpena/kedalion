// g1: errors, migration, stores, settings. Spec: browser.md L245-253 (§ readOnlyHint and error codes: kinds), L336-348 (§ Stores),
// L349-369 (§ Settings, `browser.*` rows only; integrations rows are g14), L164-177 (§ Steps log: the browser_step table only);
// lifecycle.md L53, L87 (browser_step deletion). OLD: kedalion/packages/view-browser/src/server/settings.ts, mcp/targets.ts.
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g36-browser-service.md (Step 1).
import type { AppError } from "@kedalion/contract";
import type { Db, Migration } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { BrowserConfig, BrowserErrorCode } from "../types";

export interface TargetDef {
  text?: string;
  selector?: string;
  label?: string;
}
export interface KnowledgeRow {
  origin: string;
  name: string;
  text: string;
  updatedAt: number;
}
export interface KnowledgeStore {
  get(origin: string, name: string): KnowledgeRow | undefined;
  list(origin?: string): KnowledgeRow[];
  put(origin: string, name: string, text: string): void;
  remove(origin: string, name: string): boolean;
  countFor(origin: string): number;
  count(): number;
}
export interface BrowserStores {
  favorites: { get(): string[]; set(urls: string[]): void };
  targets: {
    get(origin: string, name: string): (TargetDef & { origin: string; name: string }) | undefined;
    list(origin?: string): (TargetDef & { origin: string; name: string })[];
    set(origin: string, name: string, def: TargetDef): void;
    remove(origin: string, name: string): boolean;
  };
  notes: KnowledgeStore;
  /** `text` holds the JSON of the extractor fields. */
  extractors: KnowledgeStore;
}

/** AppError with the kind of the code (notfound / forbidden / internal / invalid). */
export function browserError(_code: BrowserErrorCode, _message: string): AppError {
  return notImplemented("g1");
}

/** Migration 1 of owner "browser": the five tables of BROWSER_TABLES. */
export function browserMigrations(): Migration[] {
  return notImplemented("g1");
}

export function createBrowserStores(_db: Db): BrowserStores {
  return notImplemented("g1");
}

/** `settingsGroup("browser", {...})` of @kedalion/contract; returned value goes into ModuleDef.settings. */
export function browserSettings(): import("@kedalion/contract").GroupShape {
  return notImplemented("g1");
}

/** Reads the `browser.*` values from a config snapshot, defaults applied. */
export function readBrowserConfig(_config: Record<string, unknown>): BrowserConfig {
  return notImplemented("g1");
}
