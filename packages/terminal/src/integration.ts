import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ShellId } from "@kedalion/contract/terminal-protocol";
import { appHome } from "@kedalion/platform/paths";

/** Shells that get an integration script. */
export type IntegratedShell = "bash" | "git-bash" | "zsh" | "fish" | "powershell" | "pwsh" | "cmd";

const lf = (s: string) => s.replace(/\r\n/g, "\n");

const load = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`./integration/${name}`, import.meta.url)), "utf8");

let cached: Record<string, string> | undefined;

/** Files written under the integration dir: relative path to content (loaded once per process). */
export function integrationFiles(): Record<string, string> {
  if (cached) return cached;
  const files: Record<string, string> = {
    "bash.sh": lf(load("bash.sh")),
    "fish.fish": lf(load("fish.fish")),
    "pwsh.ps1": load("pwsh.ps1").replace(/\r?\n/g, "\r\n"),
    "zsh/.zshrc": lf(load("zshrc.zsh")),
  };
  const forward = lf(load("zsh-forward.zsh"));
  for (const name of [".zshenv", ".zprofile", ".zlogin"]) files[`zsh/${name}`] = forward.replaceAll("__DB_FILE__", name);
  cached = files;
  return files;
}

export const defaultIntegrationDir = (): string => join(appHome(), "shell");

const written = new Set<string>();

/** Creates `dir` (mode 0o700) and throws unless it is a real directory, not a link, owned by the current user. */
function privateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`Shell integration folder is not a plain directory: ${dir}`);
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
    throw new Error(`Shell integration folder is owned by another user: ${dir}`);
  }
}

/** Writes the scripts to `dir` once per process; a file with identical content is left alone. */
export function ensureIntegrationFiles(dir: string = defaultIntegrationDir()): void {
  if (written.has(dir)) return;
  privateDir(dir);
  for (const [rel, content] of Object.entries(integrationFiles())) {
    const path = join(dir, rel);
    if (rel.includes("/")) privateDir(join(path, ".."));
    let current: string | null = null;
    try {
      current = readFileSync(path, "utf8");
    } catch {}
    if (current === content) continue;
    writeFileSync(path, content, { mode: 0o600 });
  }
  written.add(dir);
}

/** The integrated shell an argv runs: the profile's shell id, or for `auto` the executable's base name. */
export function integratedShell(id: ShellId | "custom", argv: string[]): IntegratedShell | null {
  let kind: string = id;
  if (id === "auto") {
    const exe = argv[0] ?? "";
    kind = exe
      .slice(Math.max(exe.lastIndexOf("/"), exe.lastIndexOf("\\")) + 1)
      .toLowerCase()
      .replace(/\.exe$/, "");
  }
  switch (kind) {
    case "bash":
    case "git-bash":
    case "zsh":
    case "fish":
    case "powershell":
    case "pwsh":
    case "cmd":
      return kind;
    default:
      return null;
  }
}

/** Forward slashes: Windows shells and Git Bash accept them, and they need no escaping. */
const slashes = (p: string) => p.replace(/\\/g, "/");

const LOGIN_FLAGS = new Set(["-l", "--login", "-i"]);

/**
 * Argv and env that load the integration script for `shell` (files already in `dir`).
 * `env` is the env the session would get otherwise; the result env merges into it.
 */
export function withIntegration(
  shell: IntegratedShell,
  argv: string[],
  env: Record<string, string | undefined>,
  dir: string,
): { argv: string[]; env: Record<string, string> } {
  const [exe = "", ...args] = argv;
  switch (shell) {
    case "bash":
    case "git-bash":
      return {
        argv: [exe, "--rcfile", slashes(join(dir, "bash.sh")), ...args.filter((a) => !LOGIN_FLAGS.has(a)), "-i"],
        env: {},
      };
    case "zsh":
      return { argv, env: { ZDOTDIR: join(dir, "zsh"), KEDALION_USER_ZDOTDIR: env.ZDOTDIR ?? "" } };
    case "fish":
      return { argv: [...argv, "--init-command", `source '${join(dir, "fish.fish").replace(/[\\']/g, "\\$&")}'`], env: {} };
    case "powershell":
    case "pwsh": {
      const path = join(dir, "pwsh.ps1").replace(/'/g, "''");
      return {
        argv: [...argv, "-NoExit", "-Command", `. ([scriptblock]::Create([IO.File]::ReadAllText('${path}')))`],
        env: {},
      };
    }
    case "cmd": {
      const user = env.PROMPT || "$P$G";
      return { argv, env: { PROMPT: `$E]133;D$E\\$E]7;file://localhost/$P$E\\$E]133;A$E\\${user}$E]133;B$E\\` } };
    }
  }
}
