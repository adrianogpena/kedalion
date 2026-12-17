import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { manifestPath, readManifest, type InstallManifest, type StatusLineEntry } from "./manifest";
import { AUMID_KEY, PROTOCOL_ICON_KEY, RUN_KEY, RUN_VALUE, type InstallPorts } from "./ports";

export interface UninstallOptions {
  platform: NodeJS.Platform;
  home: string;
  defaultHome: string;
  register: boolean;
  ports: InstallPorts;
  /** The folder holding the Claude account folders (`.claude`, ...); the user's home by default. */
  accountsRoot?: string;
  log?: (line: string) => void;
  now?: () => Date;
}

/** Puts one `statusLine` back; false when the file is a link, no longer holds our command, or cannot be read or written. */
function restoreStatusLine(entry: StatusLineEntry, now: Date): boolean {
  if (!existsSync(entry.file)) return false;
  let settings: Record<string, unknown>;
  try {
    if (lstatSync(entry.file).isSymbolicLink()) return false;
    settings = JSON.parse(readFileSync(entry.file, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
  } catch {
    return false;
  }
  const current = settings.statusLine as { command?: unknown } | undefined;
  if (entry.command !== undefined && current?.command !== entry.command) return false;
  if (entry.previous === null || entry.previous === undefined) delete settings.statusLine;
  else settings.statusLine = entry.previous;
  const tmp = `${entry.file}.tmp`;
  try {
    copyFileSync(entry.file, `${entry.file}.bak-${now.toISOString().replace(/[:.]/g, "-")}`);
    writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode: statSync(entry.file).mode & 0o777 });
    renameSync(tmp, entry.file);
    return true;
  } catch {
    rmSync(tmp, { force: true });
    return false;
  }
}

/**
 * The accounts whose statusLine the app itself installed (Agents settings): `<home>/statusline/state.json` holds the
 * previous value per account, and the account name is its folder under `accountsRoot`. Returns the settings files it restored.
 */
function restoreAppStatusLines(home: string, accountsRoot: string, now: Date, log: (line: string) => void): Set<string> {
  const done = new Set<string>();
  const stateFile = join(home, "statusline", "state.json");
  if (!existsSync(stateFile)) return done;
  let state: Record<string, { previous?: unknown; command?: string }>;
  try {
    state = JSON.parse(readFileSync(stateFile, "utf8")) as typeof state;
  } catch {
    log(`${stateFile} could not be read; the statusLine entries were not restored.`);
    return done;
  }
  for (const [account, entry] of Object.entries(state)) {
    if (!/^[\w.-]+$/.test(account) || typeof entry !== "object" || entry === null) continue;
    const file = join(accountsRoot, account, "settings.json");
    if (restoreStatusLine({ file, previous: entry.previous ?? null, ...(entry.command === undefined ? {} : { command: entry.command }) }, now)) {
      delete state[account];
      done.add(file);
      log(`statusLine in ${file} restored.`);
    } else log(`statusLine in ${file} was not restored (not ours any more, a link, or not readable or writable).`);
  }
  const tmp = `${stateFile}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, stateFile);
  return done;
}

/**
 * Exit code. Restores the statusLine entries first, on every platform and without a manifest: the app installs them, not `install-app`.
 * Then, on Windows, every value the manifest holds, and removes the manifest.
 */
export async function runUninstall(opts: UninstallOptions): Promise<number> {
  const log = opts.log ?? (() => {});
  if (opts.home !== opts.defaultHome && !opts.register) {
    log("KEDALION_HOME is not the default data home: uninstall-app changes the system for it only with --register.");
    return 1;
  }
  const now = (opts.now ?? (() => new Date()))();
  const restored = restoreAppStatusLines(opts.home, opts.accountsRoot ?? homedir(), now, log);
  if (opts.platform !== "win32") {
    if (restored.size > 0) return 0;
    log("Nothing to uninstall: no statusline was restored, and shortcuts are Windows only.");
    return 1;
  }
  const manifest: InstallManifest | null = readManifest(opts.home);
  if (!manifest) {
    if (restored.size > 0) return 0;
    log("Nothing to uninstall: there is no install manifest in the data home.");
    return 1;
  }
  const { ports } = opts;

  for (const path of manifest.created) rmSync(path, { force: true });
  for (const old of manifest.oldShortcuts) {
    if (!existsSync(old.backup)) {
      log(`The backup of ${old.path} is missing; it was not restored.`);
      continue;
    }
    mkdirSync(dirname(old.path), { recursive: true });
    copyFileSync(old.backup, old.path);
  }

  if (manifest.run.value !== null) await ports.registry.setValue(RUN_KEY, RUN_VALUE, manifest.run.value);
  else await ports.registry.deleteValue(RUN_KEY, RUN_VALUE);

  if (manifest.protocol.command !== null) await ports.protocol.register(manifest.protocol.command);
  else await ports.protocol.unregister();
  const icon = await ports.registry.getValue(PROTOCOL_ICON_KEY, null);
  if (icon !== null && /kedalion\.ico/i.test(icon)) await ports.registry.deleteKey(PROTOCOL_ICON_KEY);

  if (!manifest.aumid.existed) await ports.registry.deleteKey(AUMID_KEY);
  else {
    if (manifest.aumid.displayName !== null) await ports.registry.setValue(AUMID_KEY, "DisplayName", manifest.aumid.displayName);
    else await ports.registry.deleteValue(AUMID_KEY, "DisplayName");
    if (manifest.aumid.iconUri !== null) await ports.registry.setValue(AUMID_KEY, "IconUri", manifest.aumid.iconUri);
    else await ports.registry.deleteValue(AUMID_KEY, "IconUri");
  }

  for (const entry of manifest.statusLine) {
    if (!restored.has(entry.file) && !restoreStatusLine(entry, now)) log(`statusLine in ${entry.file} was not restored (not ours any more or unreadable).`);
  }

  rmSync(manifestPath(opts.home), { force: true });
  log("uninstall-app: previous values restored.");
  return 0;
}
