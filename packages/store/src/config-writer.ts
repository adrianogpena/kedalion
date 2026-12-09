import { copyFileSync, constants, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ConfigWriter } from "@kedalion/core/ports";
import { restrict } from "@kedalion/platform/fileperms";
import { writeJson } from "@kedalion/platform/json-file";
import type { RenameRetryOptions } from "@kedalion/platform/rename-retry";

const STALE_MS = 60_000;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface ConfigWriterOptions {
  /** Test hook for the rename step. */
  renameOptions?: RenameRetryOptions;
  /** Test hook; default `fileperms.restrict`. */
  restrict?: (file: string) => void;
  now?: () => number;
}

/** Removes `<file>.<pid>.<8 hex>.kd-tmp` leftovers (any pid, older than a minute) beside `file`; nothing else. */
export function sweepStaleTemps(file: string, now = Date.now()): string[] {
  const re = new RegExp(`^${escapeRe(basename(file))}\\.\\d+\\.[0-9a-f]{8}\\.kd-tmp$`);
  const dir = dirname(file);
  const removed: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return removed;
  }
  for (const n of names) {
    if (!re.test(n)) continue;
    const path = join(dir, n);
    try {
      if (now - statSync(path).mtimeMs < STALE_MS) continue;
      rmSync(path, { force: true });
      removed.push(n);
    } catch {
      // in use or gone
    }
  }
  return removed;
}

export interface StoreConfigWriter extends ConfigWriter {
  write(file: string, value: unknown): Promise<void>;
}

/** Atomic tmp + rename (Windows retry), mode 0600, then `fileperms`; sweeps only its own stale temps. */
export function createConfigWriter(opts: ConfigWriterOptions = {}): StoreConfigWriter {
  const lock = opts.restrict ?? restrict;
  return {
    async write(file, value) {
      sweepStaleTemps(file, (opts.now ?? Date.now)());
      await writeJson(file, value, { mode: 0o600, renameOptions: opts.renameOptions });
      lock(file);
    },
  };
}

/**
 * Importer step 7a: an existing `config.json` is first copied to `config.json.pre-import.bak` (exclusive create,
 * first copy wins). A failed copy never blocks the write. Returns true when a copy was made.
 */
export function preImportCopy(file: string): boolean {
  if (!existsSync(file)) return false;
  try {
    copyFileSync(file, `${file}.pre-import.bak`, constants.COPYFILE_EXCL);
    return true;
  } catch {
    return false;
  }
}
