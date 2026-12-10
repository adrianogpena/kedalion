import { approvalKey } from "@kedalion/core/approvals";
import { isShellId, SHELL_IDS, type ShellId } from "@kedalion/contract/terminal-protocol";

export { isShellId, SHELL_IDS, type ShellId };

export interface ShellLookup {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  exists(path: string): boolean;
  /** `terminal.shellPaths`: shell id to absolute path. */
  shellPaths?: Record<string, string>;
  /** `ctx.approvals.isApproved`; a `shellPaths` entry counts only when approved. */
  isApproved?(key: string): boolean;
}

const POSIX_DIRS = ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];

const firstExisting = (paths: string[], exists: (p: string) => boolean): string | undefined => paths.find(exists);

const baseName = (path: string) =>
  path
    .slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)
    .toLowerCase()
    .replace(/\.exe$/, "");

const posixArgs = (name: string): string[] => {
  if (name === "zsh") return ["-l", "-o", "nopromptsp"];
  if (name === "bash" || name === "fish" || name === "sh" || name === "dash") return ["-l"];
  return [];
};

/** The args a shell gets, by id (`auto` by the executable's name). */
function argsFor(id: ShellId, path: string): string[] {
  switch (id) {
    case "powershell":
    case "pwsh":
      return ["-NoLogo"];
    case "git-bash":
      return ["--login", "-i"];
    case "cmd":
    case "wsl":
      return [];
    case "auto": {
      const name = baseName(path);
      return name === "powershell" || name === "pwsh" ? ["-NoLogo"] : posixArgs(name);
    }
    default:
      return posixArgs(id);
  }
}

const posixShell = (name: string, { exists }: ShellLookup): string[] | null => {
  const path = firstExisting(
    POSIX_DIRS.map((d) => `${d}/${name}`),
    exists,
  );
  return path ? [path, ...posixArgs(name)] : null;
};

function windowsShell(id: ShellId, { env, exists }: ShellLookup): string[] | null {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  const programFiles = env.ProgramFiles ?? "C:\\Program Files";
  const programFilesX86 = env["ProgramFiles(x86)"];
  const localAppData = env.LOCALAPPDATA;
  const pick = (paths: (string | undefined)[], args: string[] = []): string[] | null => {
    const found = firstExisting(
      paths.filter((p): p is string => !!p),
      exists,
    );
    return found ? [found, ...args] : null;
  };
  switch (id) {
    case "powershell":
      return pick([`${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`], ["-NoLogo"]);
    case "pwsh":
      return pick(
        [`${programFiles}\\PowerShell\\7\\pwsh.exe`, localAppData && `${localAppData}\\Microsoft\\WindowsApps\\pwsh.exe`],
        ["-NoLogo"],
      );
    case "cmd":
      return pick([`${root}\\System32\\cmd.exe`]);
    case "wsl":
      return pick([`${root}\\System32\\wsl.exe`]);
    case "git-bash":
      return pick(
        [
          `${programFiles}\\Git\\bin\\bash.exe`,
          programFilesX86 && `${programFilesX86}\\Git\\bin\\bash.exe`,
          localAppData && `${localAppData}\\Programs\\Git\\bin\\bash.exe`,
        ],
        ["--login", "-i"],
      );
    default:
      return null;
  }
}

function posixAuto(lookup: ShellLookup): string[] | null {
  const login = lookup.env.SHELL;
  if (login?.startsWith("/") && lookup.exists(login)) return [login, ...posixArgs(baseName(login))];
  return posixShell("bash", lookup) ?? posixShell("sh", lookup);
}

function defaultShell(id: ShellId, lookup: ShellLookup): string[] | null {
  if (lookup.platform === "win32") return id === "auto" ? windowsShell("powershell", lookup) : windowsShell(id, lookup);
  switch (id) {
    case "auto":
      return posixAuto(lookup);
    case "pwsh": {
      const path = firstExisting(
        ["/usr/local/bin/pwsh", "/usr/bin/pwsh", "/opt/homebrew/bin/pwsh", "/opt/microsoft/powershell/7/pwsh"],
        lookup.exists,
      );
      return path ? [path, "-NoLogo"] : null;
    }
    case "bash":
    case "zsh":
    case "fish":
    case "sh":
      return posixShell(id, lookup);
    default:
      return null;
  }
}

/**
 * Argv for a shell id on this machine; null when the id does not apply to the platform or is not installed.
 * A `shellPaths` entry that exists and is approved wins over the platform defaults.
 */
export function resolveShell(id: ShellId, lookup: ShellLookup): string[] | null {
  const set = lookup.shellPaths?.[id];
  if (typeof set === "string" && set !== "" && lookup.exists(set) && lookup.isApproved?.(approvalKey.shellPath(id, set)) === true) {
    return [set, ...argsFor(id, set)];
  }
  return defaultShell(id, lookup);
}

export function availableShells(lookup: ShellLookup): ShellId[] {
  return SHELL_IDS.filter((id) => resolveShell(id, lookup) !== null);
}
