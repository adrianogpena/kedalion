import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { AppError, route } from "@kedalion/contract";
import {
  MAX_COLS,
  MAX_ROWS,
  type ShellId,
  type TerminalProfileInfo,
} from "@kedalion/contract/terminal-protocol";
import { late, type RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { plainShellEnv } from "./env";
import { defaultIntegrationDir, ensureIntegrationFiles, integratedShell, withIntegration } from "./integration";
import type { Launchers } from "./launchers";
import { mergeProfiles, profileArgv } from "./profiles";
import { terminalHolder } from "./routes";
import type { Sessions } from "./sessions";
import type { TerminalSettings } from "./settings";
import { bind } from "./socket";
import { availableShells, resolveShell, type ShellLookup } from "./shells";

export type CwdResolver = (root: string, path: string) => string | Promise<string>;

export interface OpenDeps {
  sessions: Pick<Sessions, "create">;
  settings(): TerminalSettings;
  /** Env, platform, file existence and approvals for shell lookup; `shellPaths` comes from the settings. */
  lookup(): Omit<ShellLookup, "shellPaths">;
  launchers(): Launchers;
  /** Resolves `root`+`path` to a folder; unset until the files module fills it. */
  resolveCwd(): CwdResolver | undefined;
  isDir?(path: string): boolean;
  home?: string;
  integrationDir?: string;
  ensureIntegration?(dir: string): void;
  warn?(message: string): void;
}

/** Filled by the terminal module's `start`. */
export const openHolder = late<OpenDeps>("terminal");

let cwdResolver: CwdResolver | undefined;

/** The files module fills this once it can resolve a project root id and relative path to a folder. */
export function setCwdResolver(fn: CwdResolver | undefined): void {
  cwdResolver = fn;
}

export const getCwdResolver = (): CwdResolver | undefined => cwdResolver;

const invalid = (code: string, message: string) => new AppError("invalid", code, message);

const openInput = z.strictObject({
  cols: z.number().int().min(1).max(MAX_COLS),
  rows: z.number().int().min(1).max(MAX_ROWS),
  profile: z.string().min(1).max(64).optional(),
  dir: z.string().max(1024).optional(),
  root: z.string().min(1).max(200).optional(),
  path: z.string().max(1024).optional(),
  launcher: z.strictObject({ kind: z.string().max(64), args: z.unknown() }).optional(),
});
export type OpenInput = z.infer<typeof openInput>;

export const openRoute = route({
  id: "terminal.open",
  input: openInput,
  output: z.strictObject({ session: z.string(), ticket: z.string() }),
});
export const shellsRoute = route({ id: "terminal.shells", input: z.strictObject({}), output: z.array(z.string()) });
export const profilesRoute = route({
  id: "terminal.profiles",
  input: z.strictObject({}),
  output: z.array(z.looseObject({ id: z.string() })),
});
export const launchersRoute = route({
  id: "terminal.launchers",
  input: z.strictObject({}),
  output: z.array(z.strictObject({ id: z.string(), label: z.string() })),
});

const makeLookup = (deps: OpenDeps): ShellLookup => ({
  ...deps.lookup(),
  shellPaths: deps.settings().shellPaths,
});

const listProfiles = (deps: OpenDeps): TerminalProfileInfo[] =>
  mergeProfiles(deps.settings().profiles as never, makeLookup(deps));

interface Picked {
  id: ShellId | "custom";
  argv: string[];
  profile?: TerminalProfileInfo;
}

function pickShell(deps: OpenDeps, lookup: ShellLookup, requested: string | undefined): Picked {
  const auto = (): Picked => {
    const argv = resolveShell("auto", lookup);
    if (!argv) throw invalid("terminalNoShell", "No shell found on this machine.");
    return { id: "auto", argv };
  };
  if (requested !== undefined && requested !== "auto") {
    const profile = listProfiles(deps).find((p) => p.id === requested);
    if (!profile) throw invalid("terminalProfile", "Unknown terminal profile.");
    const argv = profileArgv(profile, lookup);
    if (!argv) throw invalid("terminalNoShell", "The profile shell is not on this machine.");
    return { id: profile.shell, argv, profile };
  }
  if (requested === "auto") return auto();
  const fallback = deps.settings().defaultProfile;
  if (fallback !== "auto") {
    const profile = listProfiles(deps).find((p) => p.id === fallback);
    const argv = profile && profileArgv(profile, lookup);
    if (profile && argv) return { id: profile.shell, argv, profile };
  }
  return auto();
}

/** An absolute existing directory from `p` (`~` = home), or null. */
function dirOf(deps: OpenDeps, lookup: ShellLookup, p: string | undefined): string | null {
  if (!p) return null;
  const home = deps.home ?? homedir();
  const expanded = p === "~" || p.startsWith("~/") || p.startsWith("~\\") ? home + p.slice(1) : p;
  const abs = lookup.platform === "win32" ? win32.isAbsolute : posix.isAbsolute;
  const isDir =
    deps.isDir ??
    ((x: string) => {
      try {
        return statSync(x).isDirectory();
      } catch {
        return false;
      }
    });
  return abs(expanded) && isDir(expanded) ? expanded : null;
}

async function pickCwd(deps: OpenDeps, lookup: ShellLookup, b: OpenInput, profile?: TerminalProfileInfo): Promise<string> {
  if (b.root !== undefined) {
    const resolve = deps.resolveCwd();
    if (!resolve) throw invalid("terminalNoResolver", "Working directories are not available.");
    return resolve(b.root, b.path ?? "");
  }
  return (
    dirOf(deps, lookup, b.dir) ??
    dirOf(deps, lookup, profile?.cwd) ??
    dirOf(deps, lookup, deps.settings().cwd) ??
    deps.home ??
    homedir()
  );
}

/** `terminal.open`: picks the shell or launcher, the cwd and the env, then creates the session. */
export async function openTerminal(deps: OpenDeps, b: OpenInput): Promise<string> {
  const lookup = makeLookup(deps);
  const settings = deps.settings();
  const picked = pickShell(deps, lookup, b.profile);
  const profile = picked.profile;
  let cmd = picked.argv;
  let label = profile?.name ?? (picked.id === "auto" ? "shell" : picked.id);
  let env: Record<string, string>;
  let launcher: string | undefined;
  let meta: Record<string, unknown> | undefined;
  let shell: string | undefined = picked.id;

  if (b.launcher !== undefined) {
    const resolved = deps.launchers().resolve(b.launcher.kind, b.launcher.args, { shell: picked.argv });
    if (!resolved) throw invalid("terminalLauncher", "Unknown or invalid launcher.");
    ({ cmd, env, label, meta, launcher } = resolved);
    shell = undefined;
  } else {
    env = plainShellEnv(lookup.env, profile?.env);
    const kind = picked.id === "custom" ? null : integratedShell(picked.id, cmd);
    if (kind && profile?.shellIntegration !== false && settings.shellIntegration !== false) {
      const dir = deps.integrationDir ?? defaultIntegrationDir();
      try {
        (deps.ensureIntegration ?? ensureIntegrationFiles)(dir);
        const injected = withIntegration(kind, cmd, env, dir);
        cmd = injected.argv;
        env = { ...env, ...injected.env };
      } catch (err) {
        deps.warn?.(`Shell integration skipped: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  const cwd = await pickCwd(deps, lookup, b, launcher ? undefined : profile);
  const info = deps.sessions.create({
    argv: cmd,
    cwd,
    env,
    cols: b.cols,
    rows: b.rows,
    label,
    launcher,
    meta,
    profile: launcher ? undefined : profile?.id,
    shell,
  });
  return info.id;
}

export const defaultLookup = (): Omit<ShellLookup, "shellPaths"> => ({
  platform: process.platform,
  env: process.env,
  exists: existsSync,
});

/** `terminal.open`, `.shells`, `.profiles` and `.launchers`; the session routes live in `routes.ts`. */
export const openRoutes: RouteImpl[] = [
  {
    def: openRoute,
    handler: async (i: OpenInput) => {
      const session = await openTerminal(openHolder.get(), i);
      const ticket = terminalHolder.get().tickets.issue();
      bind(ticket, { session, view: "interactive" });
      return { session, ticket };
    },
  },
  { def: shellsRoute, handler: () => availableShells(makeLookup(openHolder.get())) },
  { def: profilesRoute, handler: () => listProfiles(openHolder.get()) },
  { def: launchersRoute, handler: () => openHolder.get().launchers().list() },
];
