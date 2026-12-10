// g9: Claude command resolution, env, launcher (terminal LauncherEntry), prepare, hooks.
// Spec: agents.md L116-123 (§ Hooks and approvals), L124-134 (§ Launcher), L226-243 (§ Actions: `prepare`); app.md § Command approvals.
// OLD: kedalion/packages/view-agents/src/server/launcher.ts, claude-command.ts (resolveClaudeCommand L75, createClaudeCommand L101),
// claude-env.ts, hooks.ts (hookKey L111, defaultHookSpawn L117, createHooks L135 only) and tests.
import type { LauncherEntry } from "@kedalion/terminal";
import { notImplemented } from "../skeleton";
import type { AgentAccount, AgentStatus, HookEvent, HookKey } from "../types";
import type { LaunchStore } from "./g5";

export const CLAUDE_LAUNCHER_KIND = "claude";

export interface ClaudeCommand {
  argv(): Promise<string[]>;
  extraArgs(): string[];
  available(): Promise<boolean>;
  invalidate(): void;
}

export function createClaudeCommand(_deps: {
  settings(): { claudeCommand: string; claudeArgs: string[] };
  isApproved(key: string): boolean;
  where?(name: string): Promise<string | null>;
  exists?(path: string): boolean;
  platform?: NodeJS.Platform;
}): ClaudeCommand {
  return notImplemented("g9");
}

export function claudeEnv(_account: AgentAccount, _base: NodeJS.ProcessEnv, _opts: { mcpToken?: string; launchId: string }): NodeJS.ProcessEnv {
  return notImplemented("g9");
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

export function createPendingLaunches(): PendingLaunches {
  return notImplemented("g9");
}

export function createClaudeLauncher(_deps: {
  accounts(): AgentAccount[];
  command: ClaudeCommand;
  mcpConfig(): string | readonly string[] | undefined;
  mcpToken(): string | undefined;
  pending: PendingLaunches;
  launches: LaunchStore;
  now(): number;
}): LauncherEntry {
  return notImplemented("g9");
}

export type PrepareResult =
  | { ok: true; sessionId: string; launchId: string; cwd: string; launcher: { kind: "claude"; args: { account: string; launchId: string; sessionId: string; resume: boolean } }; warn?: { live: number; cap: number } }
  | { ok: false; error: "cwdMissing"; cwd: string }
  | { ok: false; error: "unknownAccount" | "claudeNotFound" };

export interface LaunchPreparer {
  prepare(input: { account: string; sessionId?: string; dir?: string }): Promise<PrepareResult>;
}

export function createLaunchPreparer(_deps: {
  accounts(): AgentAccount[];
  pending: PendingLaunches;
  command: ClaudeCommand;
  hasTranscript(account: string, sessionId: string): boolean;
  sessionCwd(sessionId: string): string | undefined;
  liveClaudeCount(): number;
  softCap(): number;
}): LaunchPreparer {
  return notImplemented("g9");
}

export function hookKeyOf(_status: AgentStatus): HookKey | undefined {
  return notImplemented("g9");
}

export interface Hooks {
  runHook(ev: HookEvent): void;
}

export function createHooks(_deps: {
  hooks(): Record<HookKey, string>;
  isApproved(key: string): boolean;
  notify(toast: { title: string; body: string }): void;
  env?(): NodeJS.ProcessEnv;
  timeoutMs?: number;
}): Hooks {
  return notImplemented("g9");
}
