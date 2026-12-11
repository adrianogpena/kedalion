import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const MANIFEST_NAME = "install-manifest.json";

/** One `statusLine` entry the app changed in a Claude settings file. */
export interface StatusLineEntry {
  /** The `settings.json` that was changed. */
  file: string;
  /** The `statusLine` value before the change; null = there was none. */
  previous: unknown;
  /** The command now installed; the entry is restored only while the file still holds it. */
  command?: string;
}

export interface ShortcutRecord {
  /** Where an old shortcut was found. */
  path: string;
  /** Copy of the old file kept under `<home>/install-backup`. */
  backup: string;
}

/** Everything `install-app` replaced, written before the first change. */
export interface InstallManifest {
  version: 1;
  createdAt: string;
  protocol: { command: string | null };
  aumid: { existed: boolean; displayName: string | null; iconUri: string | null };
  run: { value: string | null };
  oldShortcuts: ShortcutRecord[];
  /** Shortcuts the install wrote. */
  created: string[];
  statusLine: StatusLineEntry[];
}

export function manifestPath(home: string): string {
  return join(home, MANIFEST_NAME);
}

export function readManifest(home: string): InstallManifest | null {
  const file = manifestPath(home);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<InstallManifest>;
    if (raw.version !== 1 || !raw.protocol || !raw.aumid || !raw.run) return null;
    return {
      version: 1,
      createdAt: raw.createdAt ?? "",
      protocol: raw.protocol,
      aumid: raw.aumid,
      run: raw.run,
      oldShortcuts: raw.oldShortcuts ?? [],
      created: raw.created ?? [],
      statusLine: raw.statusLine ?? [],
    };
  } catch {
    return null;
  }
}

export function writeManifest(home: string, manifest: InstallManifest): void {
  const file = manifestPath(home);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(tmp, file);
}
