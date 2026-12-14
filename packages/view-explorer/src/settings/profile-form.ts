/** The profile dialog's fields and their rules, the client copy of the `terminal.profiles` schema. */
import { isShellId, type TerminalProfile } from "../../../contract/src/terminal-protocol";
import { formatArgs, parseArgs } from "../../../ui/src/settings/model";
import { terminalSettingsStrings as S } from "../strings/terminal-settings";

export type ProfileForm = {
  id: string;
  name: string;
  shell: string;
  command: string;
  args: string;
  env: string;
  cwd: string;
  icon: string;
  hidden: boolean;
  /** `""` follows `terminal.shellIntegration`. */
  shellIntegration: "" | "true" | "false";
};

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ABSOLUTE = /^([a-zA-Z]:[\\/]|\/|\\\\)/;

const envText = (env: Record<string, string> | undefined): string =>
  Object.entries(env ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

export function formOf(p?: TerminalProfile): ProfileForm {
  return {
    id: p?.id ?? "",
    name: p?.name ?? "",
    shell: p?.shell ?? "custom",
    command: p?.command ?? "",
    args: formatArgs(p?.args ?? []),
    env: envText(p?.env),
    cwd: p?.cwd ?? "",
    icon: p?.icon ?? "",
    hidden: p?.hidden ?? false,
    shellIntegration: p?.shellIntegration === undefined ? "" : p.shellIntegration ? "true" : "false",
  };
}

export type ProfileResult = { ok: true; profile: TerminalProfile } | { ok: false; error: string };

/**
 * The profile of a form. `old` is the profile being edited: an untouched arguments or environment field keeps
 * its stored value, which the text form cannot always express.
 */
export function profileOf(f: ProfileForm, list: TerminalProfile[], old?: TerminalProfile): ProfileResult {
  const fail = (error: string): ProfileResult => ({ ok: false, error });
  const id = old?.id ?? f.id.trim();
  if (!id || id.length > 64) return fail(S.errors.id);
  if (id === "auto") return fail(S.errors.idReserved);
  if (!old && list.some((p) => p.id === id)) return fail(S.errors.idUsed);
  const builtin = isShellId(id);
  const shell = (builtin ? id : f.shell) as TerminalProfile["shell"];
  const name = f.name.trim() || id;
  if (name.length > 80) return fail(S.errors.name);

  const profile: TerminalProfile = { id, name, shell };

  if (shell === "custom") {
    const command = f.command.trim();
    if (!command) return fail(S.errors.command);
    if (command.length > 1024) return fail(S.errors.commandLength);
    if (!ABSOLUTE.test(command)) return fail(S.errors.absolute);
    profile.command = command;
  }

  const before = formOf(old);
  const args = old?.args && f.args === before.args ? old.args : parseArgs(f.args);
  if (args.length > 50 || args.some((a) => a.length > 1024)) return fail(S.errors.args);
  if (args.length) profile.args = args;

  let env: Record<string, string> = {};
  if (old?.env && f.env === before.env) env = old.env;
  else {
    for (const line of f.env.split("\n")) {
      if (!line.trim()) continue;
      const at = line.indexOf("=");
      const key = line.slice(0, Math.max(at, 0)).trim();
      const value = line.slice(at + 1);
      if (at < 0 || !ENV_KEY.test(key) || key.length > 128 || value.length > 4096) return fail(S.errors.envLine(line.trim().slice(0, 80)));
      env[key] = value;
    }
  }
  if (Object.keys(env).length > 50) return fail(S.errors.envCount);
  if (Object.keys(env).length) profile.env = env;

  const cwd = f.cwd.trim();
  if (cwd && (cwd.length > 1024 || !(cwd === "~" || /^~[\\/]/.test(cwd) || ABSOLUTE.test(cwd)))) return fail(S.errors.cwd);
  if (cwd) profile.cwd = cwd;
  const icon = f.icon.trim();
  if (icon.length > 64) return fail(S.errors.icon);
  if (icon) profile.icon = icon;
  if (f.hidden) profile.hidden = true;
  if (f.shellIntegration) profile.shellIntegration = f.shellIntegration === "true";
  return { ok: true, profile };
}
