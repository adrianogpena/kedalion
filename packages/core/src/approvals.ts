import { createHash } from "node:crypto";
import { join } from "node:path";
import { AppError } from "@kedalion/contract";
import { mergePatch, type ConfigValue, type PatchContext } from "./config-store";
import type { ConfirmQuestion, ConfirmResult } from "./confirm";

export const APPROVALS_FILE = join("agents", "approved-hooks.json");
export const NO_WINDOW_MESSAGE = "No window to confirm; open Kedalion and retry.";

export const approvalKey = {
  hook: (command: string) => command.trim(),
  claudeCommand: (command: string) => `claudeCommand:${command.trim()}`,
  claudeArgs: (args: unknown[]) => `claudeArgs:${JSON.stringify(args)}`,
  profile: (id: string, p: { shell?: unknown; command?: unknown; args?: unknown; env?: unknown }) => {
    const env = isPlain(p.env) ? p.env : {};
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(env).sort()) sorted[k] = env[k];
    return `profile:${JSON.stringify({
      shell: typeof p.shell === "string" && p.shell !== "" ? p.shell : id,
      command: typeof p.command === "string" ? p.command : "",
      args: Array.isArray(p.args) ? p.args : [],
      env: sorted,
    })}`;
  },
  shellPath: (shellId: string, path: string) => `shellPath:${shellId}:${path}`,
  browserExecutable: (path: string) => `browserExecutable:${path}`,
  externalBrowser: (path: string) => `externalBrowser:${path}`,
};

export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export interface ApprovalEntry {
  /** `[group, setting]` of the settings value, to tell whether a patch touches it. */
  path: [string, string];
  key: string;
  /** The profile id or shell id; absent for a single value. */
  entry?: string;
  /** The value shown under the message. */
  display: string;
  title: string;
  message: string;
  code: "hookNotApproved" | "commandNotApproved";
  rejectMessage: string;
}

/** Lists the approval-checked, non-empty values of a config. */
export type ApprovalRule = (config: ConfigValue) => ApprovalEntry[];

export interface ApprovalsJson {
  read<T>(file: string, accept?: (value: unknown) => value is T): T | undefined;
  write(file: string, value: unknown, opts?: { mode?: number }): void;
}

export interface UnapprovedItem {
  key: string;
  entry?: string;
}

export interface Approvals {
  /** Reads the store; nothing is approved before this. */
  load(): void;
  isApproved(key: string): boolean;
  addRules(rules: ApprovalRule[]): void;
  /** `config.approvals.get`: the non-empty approval-checked settings without an approval. */
  unapproved(config: ConfigValue): UnapprovedItem[];
  /** The config store's `check`: asks one question per unapproved entry of the patched settings. */
  check(patch: ConfigValue, current: ConfigValue, ctx?: PatchContext): Promise<void>;
}

export interface ApprovalsOptions {
  file: string;
  json: ApprovalsJson;
  confirm(q: ConfirmQuestion, opts: { page?: string }): Promise<ConfirmResult>;
  rules?: ApprovalRule[];
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const HOOK_WHEN: Record<string, string> = {
  onRunning: "starts running",
  onWaiting: "starts waiting for you",
  onDone: "finishes",
  onError: "errors or exits",
  running: "starts running",
  waiting: "starts waiting for you",
  finished: "finishes",
  error: "errors or exits",
};

const HOOK_TITLE = "Kedalion: allow hook command?";
const CLAUDE_TITLE = "Kedalion: allow Claude command?";
const PROGRAM_REJECT = "The program was not approved; settings not saved.";

function entry(
  path: [string, string],
  key: string,
  display: string,
  title: string,
  message: string,
  extra: Partial<ApprovalEntry> = {},
): ApprovalEntry {
  return { path, key, display, title, message, code: "commandNotApproved", rejectMessage: PROGRAM_REJECT, ...extra };
}

/** The approval-checked settings of the spec table; values are read defensively from the config. */
export const builtinRules: ApprovalRule[] = [
  (c) => {
    const hooks = (c.agents as Record<string, unknown> | undefined)?.hooks;
    if (!isPlain(hooks)) return [];
    const out: ApprovalEntry[] = [];
    for (const [event, v] of Object.entries(hooks)) {
      const cmd = str(v);
      if (!cmd) continue;
      out.push(
        entry(["agents", "hooks"], approvalKey.hook(cmd), cmd, HOOK_TITLE, `Allow Kedalion to run this command when an Agents session ${HOOK_WHEN[event] ?? event}?`, {
          code: "hookNotApproved",
          rejectMessage: "The hook command was not approved; settings not saved.",
        }),
      );
    }
    return out;
  },
  (c) => {
    const cmd = str((c.agents as Record<string, unknown> | undefined)?.claudeCommand);
    return cmd
      ? [
          entry(["agents", "claudeCommand"], approvalKey.claudeCommand(cmd), cmd, CLAUDE_TITLE, "Allow Kedalion to start Claude sessions with this program?", {
            rejectMessage: "The Claude command was not approved; settings not saved.",
          }),
        ]
      : [];
  },
  (c) => {
    const args = (c.agents as Record<string, unknown> | undefined)?.claudeArgs;
    return Array.isArray(args) && args.length > 0
      ? [
          entry(["agents", "claudeArgs"], approvalKey.claudeArgs(args), JSON.stringify(args), CLAUDE_TITLE, "Allow Kedalion to start Claude sessions with these extra arguments?", {
            rejectMessage: "The Claude command was not approved; settings not saved.",
          }),
        ]
      : [];
  },
  (c) => {
    const profiles = (c.terminal as Record<string, unknown> | undefined)?.profiles;
    const list: [string, Record<string, unknown>][] = Array.isArray(profiles)
      ? profiles.filter(isPlain).map((p) => [String(p.id ?? ""), p] as [string, Record<string, unknown>])
      : isPlain(profiles)
        ? Object.entries(profiles).filter((kv): kv is [string, Record<string, unknown>] => isPlain(kv[1]))
        : [];
    const out: ApprovalEntry[] = [];
    for (const [id, p] of list) {
      const hasEnv = isPlain(p.env) && Object.keys(p.env).length > 0;
      const hasArgs = Array.isArray(p.args) && p.args.length > 0;
      if (!str(p.command) && !hasArgs && !hasEnv) continue;
      const key = approvalKey.profile(id, p);
      out.push(entry(["terminal", "profiles"], key, key.slice("profile:".length), "Kedalion: allow terminal profile?", "Allow Kedalion to start terminals with this profile?", { entry: id }));
    }
    return out;
  },
  (c) => {
    const paths = (c.terminal as Record<string, unknown> | undefined)?.shellPaths;
    const list: [string, string][] = Array.isArray(paths)
      ? paths.filter(isPlain).map((p) => [String(p.shell ?? p.id ?? ""), str(p.path)] as [string, string])
      : isPlain(paths)
        ? Object.entries(paths).map(([k, v]) => [k, str(v)] as [string, string])
        : [];
    return list
      .filter(([, path]) => path !== "")
      .map(([id, path]) =>
        entry(["terminal", "shellPaths"], approvalKey.shellPath(id, path), path, "Kedalion: allow shell path?", "Allow Kedalion to start this shell from this path?", { entry: id }),
      );
  },
  (c) => {
    const path = str((c.browser as Record<string, unknown> | undefined)?.executable);
    return path
      ? [entry(["browser", "executable"], approvalKey.browserExecutable(path), path, "Kedalion: allow browser program?", "Allow Kedalion to run this program as its browser?")]
      : [];
  },
  (c) => {
    const path = str((c.general as Record<string, unknown> | undefined)?.browser);
    return path && !["edge", "chrome", "firefox"].includes(path)
      ? [entry(["general", "browser"], approvalKey.externalBrowser(path), path, "Kedalion: allow browser program?", "Allow Kedalion to open links with this program?")]
      : [];
  },
];

export function createApprovals(opts: ApprovalsOptions): Approvals {
  const rules = [...(opts.rules ?? builtinRules)];
  let loaded = false;
  let hashes = new Set<string>();

  const accept = (v: unknown): v is { sha256: string[] } =>
    isPlain(v) && Array.isArray(v.sha256) && v.sha256.every((h) => typeof h === "string");
  const readStored = (): string[] => {
    try {
      return opts.json.read(opts.file, accept)?.sha256 ?? [];
    } catch {
      return [];
    }
  };

  const entriesOf = (config: ConfigValue) => rules.flatMap((r) => r(config));
  const isApproved = (key: string) => loaded && hashes.has(hashKey(key));

  return {
    load() {
      hashes = new Set(readStored());
      loaded = true;
    },
    isApproved,
    addRules(more) {
      rules.push(...more);
    },
    unapproved(config) {
      return entriesOf(config)
        .filter((e) => !isApproved(e.key))
        .map((e) => (e.entry === undefined ? { key: e.key } : { key: e.key, entry: e.entry }));
    },
    async check(patch, current, ctx = {}) {
      const merged = mergePatch(current, patch);
      const touched = (e: ApprovalEntry) => {
        const group = patch[e.path[0]];
        return isPlain(group) && e.path[1] in group;
      };
      const seen = new Set<string>();
      const asked: ApprovalEntry[] = [];
      for (const e of entriesOf(merged)) {
        if (!touched(e) || isApproved(e.key) || seen.has(e.key)) continue;
        seen.add(e.key);
        asked.push(e);
      }
      for (const e of asked) {
        const r = await opts.confirm(
          { title: e.title, message: `${e.message}\n\n${e.display}`, ok: "Allow" },
          ctx.page === undefined ? {} : { page: ctx.page },
        );
        if (r.reason === "noWindow") throw new AppError("invalid", "noWindow", NO_WINDOW_MESSAGE);
        if (!r.ok) throw new AppError("invalid", e.code, e.rejectMessage);
      }
      if (asked.length === 0) return;
      const merged2 = new Set([...readStored(), ...hashes, ...asked.map((e) => hashKey(e.key))]);
      opts.json.write(opts.file, { sha256: [...merged2] }, { mode: 0o600 });
      hashes = merged2;
    },
  };
}
