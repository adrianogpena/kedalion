import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { headlessOpenCommand } from "@kedalion/platform/protocol";
import { readManifest, writeManifest, type InstallManifest, type ShortcutRecord } from "./manifest";
import { AUMID, AUMID_KEY, OLD_SHORTCUT_FILES, RUN_KEY, RUN_VALUE, SHORTCUT_FILE, type InstallPorts } from "./ports";

export interface InstallOptions {
  platform: NodeJS.Platform;
  /** The data home in use (`KEDALION_HOME` or the default). */
  home: string;
  /** `~/.kedalion`; a different `home` needs `register`. */
  defaultHome: string;
  register: boolean;
  /** Repository root: the launcher entry is `<root>/packages/build/src/start.ts`. */
  root: string;
  bun: string;
  conhost: string;
  startMenuDir: string;
  desktopDir: string;
  /** `.ico` or `.png` for the shortcuts and the toast registration; `bun` is the icon until one exists. */
  icon?: string;
  ports: InstallPorts;
  log?: (line: string) => void;
  now?: () => Date;
}

export function startEntry(root: string): string {
  return join(root, "packages", "build", "src", "start.ts");
}

function shortcutPaths(dirs: string[]): string[] {
  return dirs.flatMap((dir) => [SHORTCUT_FILE, ...OLD_SHORTCUT_FILES].map((name) => join(dir, name)));
}

/** Exit code. Every previous value reaches `<home>/install-manifest.json` before it is changed. */
export async function runInstall(opts: InstallOptions): Promise<number> {
  const log = opts.log ?? (() => {});
  if (opts.platform !== "win32") {
    log("install-app is not supported on this platform yet.");
    return 1;
  }
  if (opts.home !== opts.defaultHome && !opts.register) {
    log("KEDALION_HOME is not the default data home: install-app registers the system for it only with --register.");
    return 1;
  }
  const { ports } = opts;
  const dirs = [opts.startMenuDir, opts.desktopDir];
  const existing = readManifest(opts.home);
  const manifest: InstallManifest = existing ?? (await capture(opts, dirs));
  writeManifest(opts.home, manifest);

  for (const file of shortcutPaths(dirs)) rmSync(file, { force: true });
  const entry = startEntry(opts.root);
  const created: string[] = [];
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, SHORTCUT_FILE);
    ports.writeShortcut({
      path,
      target: opts.conhost,
      args: `--headless "${opts.bun}" "${entry}"`,
      workingDir: opts.root,
      description: "Kedalion",
      icon: opts.icon ?? opts.bun,
      appUserModelId: AUMID,
    });
    created.push(path);
  }
  manifest.created = [...new Set([...manifest.created, ...created])];
  writeManifest(opts.home, manifest);

  await ports.registry.deleteValue(RUN_KEY, RUN_VALUE);
  await ports.protocol.register(headlessOpenCommand(opts.conhost, opts.bun, entry), opts.icon);
  await ports.registry.setValue(AUMID_KEY, "DisplayName", "Kedalion");
  if (opts.icon) await ports.registry.setValue(AUMID_KEY, "IconUri", opts.icon);
  log(existing ? "install-app: registrations refreshed (the first install's previous values are kept)." : "install-app: done.");
  return 0;
}

async function capture(opts: InstallOptions, dirs: string[]): Promise<InstallManifest> {
  const { ports } = opts;
  const aumidExists = await ports.registry.keyExists(AUMID_KEY);
  const oldShortcuts: ShortcutRecord[] = [];
  const backups = join(opts.home, "install-backup");
  for (const path of shortcutPaths(dirs)) {
    if (!existsSync(path)) continue;
    mkdirSync(backups, { recursive: true });
    const backup = join(backups, `${oldShortcuts.length}-${path.replace(/[\\/:]+/g, "_")}`);
    copyFileSync(path, backup);
    oldShortcuts.push({ path, backup });
  }
  return {
    version: 1,
    createdAt: (opts.now ?? (() => new Date()))().toISOString(),
    protocol: { command: await ports.protocol.registered() },
    aumid: {
      existed: aumidExists,
      displayName: aumidExists ? await ports.registry.getValue(AUMID_KEY, "DisplayName") : null,
      iconUri: aumidExists ? await ports.registry.getValue(AUMID_KEY, "IconUri") : null,
    },
    run: { value: await ports.registry.getValue(RUN_KEY, RUN_VALUE) },
    oldShortcuts,
    created: [],
    statusLine: [],
  };
}
