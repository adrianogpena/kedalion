import { statSync } from "node:fs";
import { AppError } from "@kedalion/contract";
import type { AgentAccount } from "../types";
import type { ClaudeCommand } from "./claude-command";
import { isClaudeSessionId, type PendingLaunches } from "./launcher";

export type PrepareResult =
  | {
      ok: true;
      sessionId: string;
      launchId: string;
      cwd: string;
      launcher: { kind: "claude"; args: { account: string; launchId: string; sessionId: string; resume: boolean } };
      warn?: { live: number; cap: number };
    }
  | { ok: false; error: "cwdMissing"; cwd: string }
  | { ok: false; error: "unknownAccount" | "claudeNotFound" };

export interface LaunchPreparer {
  prepare(input: { account: string; sessionId?: string; dir?: string }): Promise<PrepareResult>;
}

export const CLAUDE_NOT_FOUND = "Claude was not found. Install Claude Code or set the Claude command in Settings > Agents.";

const isDirectory = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

export function createLaunchPreparer(deps: {
  accounts(): AgentAccount[];
  pending: PendingLaunches;
  command: ClaudeCommand;
  hasTranscript(account: string, sessionId: string): boolean;
  sessionCwd(sessionId: string): string | undefined;
  liveClaudeCount(): number;
  softCap(): number;
  isDir?(path: string): boolean;
  newId?(): string;
}): LaunchPreparer {
  const isDir = deps.isDir ?? isDirectory;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  return {
    async prepare({ account, sessionId, dir }) {
      if (!deps.accounts().some((a) => a.id === account)) return { ok: false, error: "unknownAccount" };
      if (sessionId !== undefined && !isClaudeSessionId(sessionId)) throw new AppError("invalid", "badSessionId", "Invalid session id.");
      if (!(await deps.command.available())) return { ok: false, error: "claudeNotFound" };
      const cwd = dir ?? (sessionId ? deps.sessionCwd(sessionId) : undefined) ?? "";
      if (!cwd || !isDir(cwd)) return { ok: false, error: "cwdMissing", cwd };
      const id = sessionId ?? newId();
      const resume = sessionId !== undefined && deps.hasTranscript(account, sessionId);
      const launchId = newId();
      deps.pending.put({ launchId, account, cwd, sessionId: id });
      const live = deps.liveClaudeCount();
      const cap = deps.softCap();
      return {
        ok: true,
        sessionId: id,
        launchId,
        cwd,
        launcher: { kind: "claude", args: { account, launchId, sessionId: id, resume } },
        ...(live >= cap ? { warn: { live, cap } } : {}),
      };
    },
  };
}
