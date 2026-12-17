import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { readJson, writeJson } from "@kedalion/platform/json-file";
import { appHome } from "@kedalion/platform/paths";
import { renameWithRetry } from "@kedalion/platform/rename-retry";
import type { InstallError, StatuslineInstaller, StatuslineStatus } from "../ext/g10";
import { writeStatuslineFiles } from "./launcher";

type Json = Record<string, unknown>;
type StatusLine = { type?: string; command?: string; padding?: number; [k: string]: unknown };
type State = Record<string, { previous: StatusLine | null; command: string }>;
type Result = { ok: true } | { ok: false; error: InstallError };

export interface InstallerDeps {
  home: string;
  accountDir(account: string): string | undefined;
  execPath: string;
  platform?: NodeJS.Platform;
  /** Allows a data home other than the default one (`--register`). */
  register?: boolean;
  /** The default data home; defaults to `appHome()`. */
  defaultHome?: string;
  /** The folder `~` stands for; defaults to `homedir()`. */
  userHome?: string;
  now?: () => Date;
}

const SAFE_ID = /^[A-Za-z0-9._-]+$/;
const MAX_ATTEMPTS = 3;
/** A path that Git Bash and PowerShell both run without quotes. */
const BARE_PATH = /^[A-Za-z0-9_.:/~-]+$/;
const OUR_COMMAND = /^(?:"(.+)[\\/]statusline\.(?:cmd|sh)" "([A-Za-z0-9._-]+)"|([A-Za-z0-9_.:/~-]+)\/statusline\.cmd ([A-Za-z0-9._-]+))$/;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const statusLineOf = (json: Json): StatusLine | undefined => (isObject(json.statusLine) ? (json.statusLine as StatusLine) : undefined);
const sameDir = (a: string, b: string, platform: NodeJS.Platform) => (platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

interface Settings {
  raw: string;
  json: Json;
  exists: boolean;
  token: string;
}

/** mtime + size + sha of the file as it is now ("missing" when absent). */
function tokenOf(file: string): string {
  try {
    const st = statSync(file);
    const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
    return `${st.mtimeMs}:${st.size}:${sha}`;
  } catch {
    return "missing";
  }
}

/** null when the file does not hold a JSON object (missing = `{}`, BOM stripped). */
function readSettings(file: string): Settings | null {
  const token = tokenOf(file);
  if (!existsSync(file)) return { raw: "", json: {}, exists: false, token };
  try {
    const raw = readFileSync(file, "utf8");
    const text = raw.replace(/^﻿/, "");
    const json: unknown = text.trim() ? JSON.parse(text) : {};
    return isObject(json) ? { raw, json, exists: true, token } : null;
  } catch {
    return null;
  }
}

/** Serializes `json` keeping the file's indent, line endings, final newline and BOM. */
function serialize(json: Json, raw: string): string {
  const indent = /^[ \t]+(?=")/m.exec(raw)?.[0] ?? "  ";
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const body = JSON.stringify(json, null, indent).replace(/\n/g, eol);
  return (raw.startsWith("﻿") ? "﻿" : "") + body + (raw === "" || /\n$/.test(raw) ? eol : "");
}

function isSharedLink(file: string): boolean {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The folder and account of a command that runs a launcher in a Kedalion `statusline` folder. */
function launcherOf(command: string | undefined, userHome: string): { dir: string; account: string } | undefined {
  const m = OUR_COMMAND.exec(command ?? "");
  if (!m) return undefined;
  const dir = (m[1] ?? m[3]!).replace(/^~(?=\/)/, () => userHome);
  return basename(dir) === "statusline" ? { dir, account: m[2] ?? m[4]! } : undefined;
}

/**
 * The statusLine of the newest backup of `file` taken before Kedalion's own was in it: the source when `state.json` lost the entry
 * (crash, deleted data folder, unreadable file). null when that backup has none, or there is no such backup.
 */
function recoverPrevious(file: string, userHome: string): StatusLine | null {
  let names: string[];
  try {
    names = readdirSync(dirname(file));
  } catch {
    return null;
  }
  const prefix = `${basename(file)}.kedalion-`;
  for (const name of names.filter((n) => n.startsWith(prefix) && n.endsWith(".bak")).sort().reverse()) {
    const backup = readSettings(join(dirname(file), name));
    if (!backup) continue;
    const line = statusLineOf(backup.json);
    if (!line || !launcherOf(line.command, userHome)) return line ?? null;
  }
  return null;
}

/**
 * The user's own statusLine behind `line`: a Kedalion launcher whose `state.json` lists that exact command is replaced by what it
 * chains, so two homes never chain each other; one without an entry runs nothing and is replaced by `recover()`. A loop gives null.
 */
function unwrap(line: StatusLine | null, userHome: string, recover: () => StatusLine | null): StatusLine | null {
  const visited = new Set<string>();
  let current = line;
  while (current?.command) {
    const launcher = launcherOf(current.command, userHome);
    if (!launcher) return current;
    let entry: State[string] | undefined;
    try {
      entry = (JSON.parse(readFileSync(join(launcher.dir, "state.json"), "utf8")) as State)[launcher.account];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return current;
    }
    if (!entry) return recover();
    if (entry.command !== current.command) return current;
    if (visited.has(current.command)) return null;
    visited.add(current.command);
    current = entry.previous;
  }
  return current;
}

type Decision = { error: InstallError } | { write: false; state?: State } | { write: true; value: StatusLine | undefined; state?: State };

export function createInstaller(deps: InstallerDeps): StatuslineInstaller {
  const platform = deps.platform ?? process.platform;
  const dir = join(deps.home, "statusline");
  const stateFile = join(dir, "state.json");
  const now = deps.now ?? (() => new Date());
  const defaultHome = deps.defaultHome ?? appHome();

  const userHome = deps.userHome ?? homedir();

  /**
   * On Windows Claude Code runs the command in Git Bash, or in PowerShell without it, where a quoted path is a parse error:
   * the path goes unquoted, with `~` for a home folder that needs quotes. Any other path is quoted and needs Git Bash.
   */
  function commandFor(launcher: string, account: string): string {
    const path = launcher.replace(/\\/g, "/");
    if (platform === "win32") {
      const base = `${userHome.replace(/\\/g, "/")}/`;
      const short = path.toLowerCase().startsWith(base.toLowerCase()) ? `~/${path.slice(base.length)}` : path;
      for (const p of [path, short]) if (BARE_PATH.test(p)) return `${p} ${account}`;
    }
    return `"${path}" "${account}"`;
  }

  async function loadState(): Promise<State> {
    return (await readJson<State>(stateFile, isObject as (v: unknown) => v is State)) ?? {};
  }

  /** null when the file exists but cannot be read: writes are refused so other accounts' `previous` is not lost. */
  async function loadStateForWrite(): Promise<State | null> {
    if (!existsSync(stateFile)) return {};
    try {
      return (await readJson<State>(stateFile, isObject as (v: unknown) => v is State)) ?? null;
    } catch {
      return null;
    }
  }

  async function saveState(state: State): Promise<void> {
    await writeJson(stateFile, state);
  }

  /** Runs a launcher of this data home, in any of the forms a command can have. */
  const isOurs = (command: string | undefined) => {
    const launcher = launcherOf(command, userHome);
    return !!launcher && sameDir(launcher.dir, dir, platform);
  };

  /**
   * Backup, final check against the file's token and write of `settings.json` with only `statusLine` changed.
   * A change between read and write reruns the whole step on the new content; the third change fails.
   * The state is written first, so a crash never leaves our command without its `previous`; `stateLast` is for a decision that
   * drops the entry, where the same rule wants the settings first.
   */
  async function edit(file: string, base: State, decide: (json: Json) => Decision, stateLast = false): Promise<InstallError | undefined> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (isSharedLink(file)) return "sharedSettings";
      const settings = readSettings(file);
      if (!settings) return "invalidSettings";
      const decision = decide(settings.json);
      if ("error" in decision) return decision.error;
      try {
        if (!decision.write) {
          if (decision.state) await saveState(decision.state);
          return undefined;
        }
        if (settings.exists) {
          const stamp = now().toISOString().replace(/[:.]/g, "-");
          copyFileSync(file, `${file}.kedalion-${stamp}.bak`);
        }
        const next: Json = { ...settings.json };
        if (decision.value === undefined) delete next.statusLine;
        else next.statusLine = decision.value;
        mkdirSync(dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.kd-tmp`;
        try {
          writeFileSync(tmp, serialize(next, settings.raw), settings.exists ? { mode: statSync(file).mode & 0o777 } : undefined);
          if (tokenOf(file) !== settings.token) continue;
          if (decision.state && !stateLast) await saveState(decision.state);
          try {
            await renameWithRetry(tmp, file, { timeoutMs: 2000 });
          } catch {
            if (decision.state && !stateLast) await saveState(base).catch(() => {});
            return "writeFailed";
          }
          // the settings are restored already: an entry left behind only names a command they no longer hold
          if (decision.state && stateLast) await saveState(decision.state).catch(() => {});
        } finally {
          rmSync(tmp, { force: true });
        }
        return undefined;
      } catch {
        return "writeFailed";
      }
    }
    return "writeFailed";
  }

  const settingsFile = (account: string) => {
    const accountDir = SAFE_ID.test(account) ? deps.accountDir(account) : undefined;
    return accountDir === undefined ? undefined : join(accountDir, "settings.json");
  };

  return {
    async install(account): Promise<Result> {
      const file = settingsFile(account);
      if (!file) return { ok: false, error: "unknownAccount" };
      if (!deps.register && !sameDir(deps.home, defaultHome, platform)) return { ok: false, error: "notRegistered" };
      let launcher: string;
      try {
        launcher = writeStatuslineFiles(dir, deps.execPath, platform);
      } catch {
        return { ok: false, error: "writeFailed" };
      }
      const state = await loadStateForWrite();
      if (!state) return { ok: false, error: "writeFailed" };
      const command = commandFor(launcher, account);
      const error = await edit(file, state, (json) => {
        const current = statusLineOf(json);
        if (current?.command === command && state[account]) return { write: false };
        const entry = state[account];
        const ours = current && entry && (current.command === command || current.command === entry.command);
        const previous = unwrap(ours || !current ? (entry?.previous ?? null) : current, userHome, () => recoverPrevious(file, userHome));
        return {
          write: true,
          value: { ...previous, type: "command", command },
          state: { ...state, [account]: { previous, command } },
        };
      });
      return error ? { ok: false, error } : { ok: true };
    },

    async uninstall(account): Promise<Result> {
      const file = settingsFile(account);
      if (!file) return { ok: false, error: "unknownAccount" };
      if (!deps.register && !sameDir(deps.home, defaultHome, platform)) return { ok: false, error: "notRegistered" };
      const state = await loadStateForWrite();
      if (!state) return { ok: false, error: "writeFailed" };
      const entry = state[account];
      if (!entry) {
        const lost = await edit(file, state, (json) =>
          isOurs(statusLineOf(json)?.command) ? { write: true, value: recoverPrevious(file, userHome) ?? undefined } : { write: false },
        );
        return lost ? { ok: false, error: lost } : { ok: true };
      }
      const { [account]: _gone, ...rest } = state;
      const error = await edit(
        file,
        state,
        (json) =>
          statusLineOf(json)?.command === entry.command
            ? { write: true, value: entry.previous ?? undefined, state: rest }
            : { write: false, state: rest },
        true,
      );
      return error ? { ok: false, error } : { ok: true };
    },

    async status(account): Promise<StatuslineStatus> {
      const file = settingsFile(account);
      const entry = (await loadState())[account];
      const settings = file ? readSettings(file) : null;
      const current = settings ? statusLineOf(settings.json) : undefined;
      return { installed: !!current && !!entry && current.command === entry.command, previous: entry?.previous?.command || null };
    },

    async fixUp(): Promise<void> {
      try {
        if (!deps.register && !sameDir(deps.home, defaultHome, platform)) return;
        const state = await loadStateForWrite();
        if (!state) return;
        const launcher = writeStatuslineFiles(dir, deps.execPath, platform);
        for (const [account, entry] of Object.entries(state)) {
          const file = settingsFile(account);
          if (!file) continue;
          const command = commandFor(launcher, account);
          if (entry.command === command) continue;
          const live = await loadStateForWrite();
          if (!live?.[account]) continue;
          await edit(file, live, (json) => {
            const current = statusLineOf(json);
            const next = { ...live, [account]: { ...live[account]!, command } };
            if (current?.command !== live[account]!.command) return { write: false, state: next };
            return { write: true, value: { ...current, command }, state: next };
          });
        }
      } catch {
        // best effort
      }
    },

    async forget(account): Promise<void> {
      try {
        const state = await loadStateForWrite();
        if (!state || !(account in state)) return;
        const { [account]: _gone, ...rest } = state;
        await saveState(rest);
      } catch {
        // best effort
      }
    },
  };
}
