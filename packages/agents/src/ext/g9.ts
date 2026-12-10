// g9: Claude command resolution, env, launcher (terminal LauncherEntry), prepare, hooks.
// Spec: agents.md L116-123 (§ Hooks and approvals), L124-134 (§ Launcher), L226-243 (§ Actions: `prepare`); app.md § Command approvals.
// Implemented in ../launch/.
export { createClaudeCommand, resolveClaudeCommand, isViaInterpreter, isInterpreterSafeArg } from "../launch/claude-command";
export type { ClaudeCommand, ClaudeCommandDeps, ResolvedCommand } from "../launch/claude-command";
export { claudeEnv, SCRUBBED_ENV } from "../launch/claude-env";
export { CLAUDE_LAUNCHER_KIND, createClaudeLauncher, createPendingLaunches, isClaudeSessionId } from "../launch/launcher";
export type { ClaudeLaunchArgs, PendingLaunch, PendingLaunches } from "../launch/launcher";
export { createLaunchPreparer, CLAUDE_NOT_FOUND } from "../launch/prepare";
export type { LaunchPreparer, PrepareResult } from "../launch/prepare";
export { createHooks, hookKeyOf, HOOK_TIMEOUT_MS } from "../launch/hooks";
export type { Hooks, HookChild, HookSpawn } from "../launch/hooks";
