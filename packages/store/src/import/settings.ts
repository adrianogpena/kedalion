// g13: settings.json to config.json, secrets.json, import-seed.json, approvals.
// Spec: import.md L38-41 (settings.json, secrets.json), L74-112 (settings key map, dropped keys), L113-127 (seed), L128-131 (approvals), L28 (unreadable secrets), L24-26 (wildcards).
import { notImplemented, type ImportContext, type ImportSource } from "./types";

/** The `settings.json` source (id `settings.json`, `config: true`). Parts of the file that go to tables belong to g15. */
export function settingsSources(): ImportSource[] {
  return notImplemented("g13");
}

/** Decrypts every ref of the old `secrets.json` (read only). `unreadable` lists the refs that failed; a corrupt file gives no refs and `corrupt: true`. */
export function readOldSecrets(_from: string, _decrypt: (blob: Uint8Array) => Uint8Array | undefined): { values: Map<string, string>; unreadable: string[]; corrupt: boolean } {
  return notImplemented("g13");
}

/** `import-seed.json` of the source home; `{}` when absent or corrupt (reported). */
export function readSeed(_from: string, _drop: (path: string, message: string) => void): Record<string, unknown> {
  return notImplemented("g13");
}

/** After every source: applies the seed to keys still unset, drops invalid values with report lines, writes config.json (pre-import copy first) and appends the approvals. */
export function finishConfig(_ctx: ImportContext): Promise<void> {
  return notImplemented("g13");
}
