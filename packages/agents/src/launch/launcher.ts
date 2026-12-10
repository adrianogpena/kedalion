import { AppError } from "@kedalion/contract";
import { isUuid, type LauncherEntry } from "@kedalion/terminal";
import type { LaunchStore } from "../state/launches";
import type { AgentAccount } from "../types";
import { claudeEnv } from "./claude-env";
import { isInterpreterSafeArg, isViaInterpreter, type ClaudeCommand } from "./claude-command";

export const CLAUDE_LAUNCHER_KIND = "claude";

const SESSION_ID = /^\w[\w.-]*$/;
const MAX_PENDING = 200;

export interface ClaudeLaunchArgs {
  account: string;
  launchId: string;
  sessionId: string;
  resume: boolean;
}

export interface PendingLaunch {
  launchId: string;
  account: string;
  cwd: string;
  sessionId: string;
}

export interface PendingLaunches {
  put(p: PendingLaunch): void;
  take(launchId: string): PendingLaunch | undefined;
}

/** Launches `prepare` handed out and the terminal has not started yet; the oldest go first past 200. */
export function createPendingLaunches(): PendingLaunches {
  const map = new Map<string, PendingLaunch>();
  return {
    put(p) {
      map.set(p.launchId, p);
      while (map.size > MAX_PENDING) {
        const first = map.keys().next();
        if (first.done) break;
        map.delete(first.value);
      }
    },
    take(launchId) {
      const p = map.get(launchId);
      map.delete(launchId);
      return p;
    },
  };
}

export const isClaudeSessionId = (x: unknown): x is string => typeof x === "string" && SESSION_ID.test(x) && !x.includes("..");

export function createClaudeLauncher(deps: {
  accounts(): AgentAccount[];
  command: ClaudeCommand;
  mcpConfig(): string | readonly string[] | undefined;
  mcpToken(): string | undefined;
  pending: PendingLaunches;
  launches: LaunchStore;
  now(): number;
  env?(): NodeJS.ProcessEnv;
}): LauncherEntry {
  const find = (id: string) => deps.accounts().find((a) => a.id === id);
  return {
    kind: CLAUDE_LAUNCHER_KIND,
    launcher: {
      label: "Claude",
      available: () => deps.command.peek()?.available !== false,
      parse(args): ClaudeLaunchArgs | null {
        if (typeof args !== "object" || args === null) return null;
        const a = args as Record<string, unknown>;
        if (typeof a.account !== "string" || !find(a.account)) return null;
        if (!isUuid(a.launchId) || !isClaudeSessionId(a.sessionId)) return null;
        if (a.resume !== undefined && typeof a.resume !== "boolean") return null;
        return { account: a.account, launchId: a.launchId, sessionId: a.sessionId, resume: a.resume === true };
      },
      command(a: ClaudeLaunchArgs) {
        const resolved = deps.command.peek();
        if (!resolved) throw new AppError("internal", "claudeNotResolved", "The Claude command is not resolved yet; call prepare first.");
        const base = resolved.argv;
        const extra = deps.command.extraArgs();
        const made = deps.mcpConfig();
        const cfg = typeof made === "string" ? [made] : [...(made ?? [])];
        if (isViaInterpreter(base)) {
          if (!cfg.every(isInterpreterSafeArg)) {
            throw new AppError("invalid", "claudeArgsViaCmd", "The MCP config path contains characters that cannot be passed to a .cmd/.bat claude command.");
          }
          if (!extra.every(isInterpreterSafeArg)) {
            throw new AppError(
              "invalid",
              "claudeArgsViaCmd",
              'Claude arguments with " % ! ^ & | < > ( ) or line breaks cannot be passed to a .cmd/.bat claude command.',
            );
          }
        }
        const p = deps.pending.take(a.launchId);
        if (!p || p.account !== a.account || p.sessionId !== a.sessionId) {
          throw new AppError("invalid", "launchUnknown", "This launch was not prepared.");
        }
        deps.launches.insert({ id: a.launchId, account: a.account, claudeSessionId: a.sessionId, cwd: p.cwd, startedAt: deps.now() });
        return [...base, a.resume ? "--resume" : "--session-id", a.sessionId, ...(cfg.length ? ["--mcp-config", ...cfg] : []), ...extra];
      },
      env(a: ClaudeLaunchArgs) {
        return claudeEnv(find(a.account) as AgentAccount, deps.env?.() ?? process.env, { mcpToken: deps.mcpToken(), launchId: a.launchId }) as Record<string, string>;
      },
      meta: (a: ClaudeLaunchArgs) => ({ agentSession: a.sessionId, account: a.account, launchId: a.launchId }),
    },
  };
}
