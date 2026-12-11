// Shared types of the importer. Skeleton: not edited by the groups that fill packages/store/src/import.
// Spec: import.md L14-32 (rules), L140-160 (cutover).
import type { Db } from "@kedalion/core/ports";

export function notImplemented(group: string): never {
  throw new Error(`not implemented: ${group}`);
}

export interface Counts {
  read: number;
  written: number;
  skipped: number;
}

export interface SourceReport extends Counts {
  source: string;
  hash: string;
}

export interface ImportReport {
  startedAt: number;
  final: boolean;
  sources: SourceReport[];
  /** Never holds a value. `path` examples: `secrets.json:<ref>`, `settings.json:editor.foo`. */
  dropped: { path: string; message: string }[];
  unreadableSecrets: number;
}

/** What only the module packages know; the app passes it in (store imports no module package). */
export interface ImportHelpers {
  /** The strict config schema: the valid value, or the issue paths (dotted keys) with messages. */
  parseConfig(value: Record<string, unknown>): { ok: true; value: Record<string, unknown> } | { ok: false; issues: { path: string; message: string }[] };
  /** Dotted keys the schema defines (`editor.fontSize`); a record setting is listed by its own key. */
  configKeys(): string[];
  /** A Dashboard panel kind, undefined when unknown: `clean` drops unknown fields, `secretKeys` are its vault fields. */
  panel(kind: string): { clean(config: unknown): Record<string, unknown>; secretKeys: string[] } | undefined;
  /** The approval key hashes of these config values (terminal profiles and shell paths, browser executable, general.browser). */
  approvalHashes(config: Record<string, unknown>): string[];
}

export interface VaultWriter {
  get(ref: string): Promise<string | undefined>;
  set(ref: string, value: string): Promise<void>;
}

export interface ImportOptions {
  db: Db;
  /** The new data home. */
  home: string;
  vault: VaultWriter;
  helpers: ImportHelpers;
  log?(message: string): void;
  now?(): number;
  /** Test seam: decrypts one DPAPI blob; undefined = cannot be decrypted. */
  decrypt?(blob: Uint8Array): Uint8Array | undefined;
  /** Test seam; default `importSources()`. */
  sources?: ImportSource[];
}

/** One run's state, shared by every source. */
export interface ImportContext {
  db: Db;
  /** The new data home. */
  home: string;
  /** The data home the sources are read from (`import.from` or `home`). */
  from: string;
  vault: VaultWriter;
  helpers: ImportHelpers;
  now(): number;
  /** Old secrets by ref, decrypted; undefined when missing or unreadable (the source then imports an unset secret). */
  secret(ref: string): string | undefined;
  /** Seed values keyed by the final setting key (import-seed.json); `{}` when absent. */
  seed: Record<string, unknown>;
  /** The config.json value being built (nested). Sources that change it declare `config: true`. */
  config: Record<string, unknown>;
  /** Maps an old id to the new one, per kind (`project`, `connection`, `environment`). */
  ids: { set(kind: string, oldId: string, newId: string): void; get(kind: string, oldId: string): string | undefined };
  drop(path: string, message: string): void;
  /** 12 lowercase hex chars. */
  newId(): string;
}

export interface ImportSource {
  /** Report and `import_run.source` id: the path relative to the data home, `#part` when a file has several (`settings.json#layouts`). */
  id: string;
  /** Path relative to the data home. A folder source names its manifest file. */
  file: string;
  /** The source changes `ctx.config`: its `import_run` row is written only after the config was saved. */
  config?: boolean;
  /**
   * Parses and prepares (async: vault writes and file copies happen here), then returns the synchronous writer the engine runs in one transaction.
   * `json` is the parsed file (the engine skips a missing or corrupt file). Throwing skips the source with a report line; the run continues.
   */
  prepare(json: unknown, ctx: ImportContext): (() => Counts) | Promise<() => Counts>;
}
