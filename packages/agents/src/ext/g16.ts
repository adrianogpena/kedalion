// g16: refresh loop, notifications, git poll, FX subscription, slim trace.files, quit guard, startup and restore; owns module.ts.
// Spec: agents.md L213-225 (§ Refresh loop), L280-285 (§ Notifications), L293-297 (§ Git status poll), L298-301 (§ Startup positions),
// L148-157 (FX: fx_updates), L286-292 (trace.files); lifecycle.md L14-33 (§ Startup order: items 11, 14), L38-61 (§ Shutdown: quit guard);
// dashboard.md L215-222 (§ Feeds: fx source config).
// OLD: kedalion/packages/view-agents/src/server.ts L330-420 (refresh), server/notify.ts, server/file-status.ts.
// Code lives in ../runtime/; this file is the exported surface.
import type { ModuleContext } from "@kedalion/core";
import { createAgentsRuntime as create, type AgentsRuntime, type AgentsRuntimeOptions } from "../runtime/runtime";

export type { AgentsRuntime, AgentsRuntimeOptions };
export { fileStatus, touchedFiles, diskDrift, gitStanding } from "../runtime/file-status";
export { createFxSync, fxTopic, storeRate } from "../runtime/fx";
export { createGitPoll, GIT_POLL_MS } from "../runtime/git-poll";
export { mergeSessions } from "../runtime/merge";
export { createTransitions, sessionLink, statusToast } from "../runtime/notify";

/** Options `module.ts` hands to `createAgentsRuntime`; tests set fakes here before starting the module. Production leaves it empty. */
export const agentsRuntimeOptions: AgentsRuntimeOptions = {};

export function createAgentsRuntime(mctx: ModuleContext, opts: AgentsRuntimeOptions = {}): Promise<AgentsRuntime> {
  return create(mctx, opts);
}
