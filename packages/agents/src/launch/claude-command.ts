import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { approvalKey } from "@kedalion/core/approvals";
import { run } from "@kedalion/proc";

const PACKAGE = ["@anthropic-ai", "claude-code"] as const;

export interface ResolvedCommand {
  /** Program and leading args (`cmd.exe /c <shim>` for a `.cmd`/`.bat`). */
  argv: string[];
  /** False when nothing was found and `argv` is a guess. */
  available: boolean;
}

export interface ClaudeCommand {
  argv(): Promise<string[]>;
  extraArgs(): string[];
  available(): Promise<boolean>;
  invalidate(): void;
  /** The last resolution, undefined until `argv()` or `available()` has finished once (the terminal launcher is synchronous). */
  peek(): ResolvedCommand | undefined;
}

export interface ClaudeCommandDeps {
  settings(): { claudeCommand: string; claudeArgs: string[] };
  isApproved(key: string): boolean;
  where?(name: string): Promise<string | null>;
  exists?(path: string): boolean;
  readText?(path: string): string | undefined;
  platform?: NodeJS.Platform;
}

const isBatch = (p: string) => /\.(cmd|bat)$/i.test(p);
const viaInterpreter = (p: string): string[] => ["cmd.exe", "/c", p];

/** True when `argv` runs a `.cmd`/`.bat` through `cmd.exe /c`, which re-parses every following argument. */
export const isViaInterpreter = (argv: readonly string[]): boolean => argv[0] === "cmd.exe" && argv[1] === "/c";

/** Whether an argument survives `cmd.exe /c <shim>` unchanged (no CR LF " % ! ^ & | < > ( )). */
export const isInterpreterSafeArg = (arg: string): boolean => !/[\r\n"%!^&|<>()]/.test(arg);

async function systemWhere(name: string): Promise<string | null> {
  try {
    const r = await run("where.exe", [name]);
    if (r.code !== 0) return null;
    return (
      r.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean) ?? null
    );
  } catch {
    return null;
  }
}

function systemReadText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function nativeFromShim(shim: string, agent: string, exists: (p: string) => boolean, readText: (p: string) => string | undefined): string | undefined {
  const pkgDir = join(dirname(shim), "node_modules", ...PACKAGE);
  const text = readText(join(pkgDir, "package.json"));
  if (!text) return undefined;
  let bin: unknown;
  try {
    bin = (JSON.parse(text) as { bin?: unknown }).bin;
  } catch {
    return undefined;
  }
  const rel =
    typeof bin === "string"
      ? bin
      : bin && typeof bin === "object"
        ? ((bin as Record<string, unknown>)[agent] ?? Object.values(bin)[0])
        : undefined;
  if (typeof rel !== "string" || !/\.exe$/i.test(rel)) return undefined;
  const exe = join(pkgDir, rel);
  return exists(exe) ? exe : undefined;
}

/** Spec order: a configured command as-is (a `.cmd`/`.bat` through the interpreter), else non-Windows `claude`, else on Windows `claude.exe`, the npm shim's native binary, the shim itself, then a marked guess. */
export async function resolveClaudeCommand(
  configured: string | undefined,
  deps: Required<Pick<ClaudeCommandDeps, "where" | "exists" | "readText" | "platform">>,
  agent = "claude",
): Promise<ResolvedCommand> {
  const set = configured?.trim();
  if (set) return { argv: deps.platform === "win32" && isBatch(set) ? viaInterpreter(set) : [set], available: true };
  if (deps.platform !== "win32") return { argv: [agent], available: true };
  const exe = await deps.where(`${agent}.exe`);
  if (exe) return { argv: [exe], available: true };
  const shim = await deps.where(`${agent}.cmd`);
  if (shim) {
    const native = nativeFromShim(shim, agent, deps.exists, deps.readText);
    return { argv: native ? [native] : viaInterpreter(shim), available: true };
  }
  return { argv: [`${agent}.exe`], available: false };
}

export function createClaudeCommand(deps: ClaudeCommandDeps): ClaudeCommand {
  const full = {
    where: deps.where ?? systemWhere,
    exists: deps.exists ?? ((p: string) => existsSync(p)),
    readText: deps.readText ?? systemReadText,
    platform: deps.platform ?? process.platform,
  };
  let cached: { set: string | undefined; promise: Promise<ResolvedCommand>; done?: ResolvedCommand } | undefined;

  const allowedCommand = (): string | undefined => {
    const set = deps.settings().claudeCommand?.trim();
    return set && deps.isApproved(approvalKey.claudeCommand(set)) ? set : undefined;
  };
  const get = (): Promise<ResolvedCommand> => {
    const set = allowedCommand();
    if (!cached || cached.set !== set) {
      const entry: NonNullable<typeof cached> = { set, promise: resolveClaudeCommand(set, full) };
      entry.promise = entry.promise.then((r) => {
        entry.done = r;
        return r;
      });
      cached = entry;
    }
    return cached.promise;
  };
  return {
    argv: async () => [...(await get()).argv],
    extraArgs() {
      const args = deps.settings().claudeArgs ?? [];
      return args.length > 0 && deps.isApproved(approvalKey.claudeArgs(args)) ? [...args] : [];
    },
    available: async () => (await get()).available,
    invalidate() {
      cached = undefined;
    },
    peek() {
      const set = allowedCommand();
      return cached && cached.set === set && cached.done ? { argv: [...cached.done.argv], available: cached.done.available } : undefined;
    },
  };
}
