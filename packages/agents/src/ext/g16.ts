// g16: refresh loop, notifications, git poll, FX subscription, slim trace.files, quit guard, startup and restore; owns module.ts.
// Spec: agents.md L213-225 (§ Refresh loop), L280-285 (§ Notifications), L293-297 (§ Git status poll), L298-301 (§ Startup positions),
// L148-157 (FX: fx_updates), L286-292 (trace.files); lifecycle.md L14-33 (§ Startup order: items 11, 14), L38-61 (§ Shutdown: quit guard);
// dashboard.md L215-222 (§ Feeds: fx source config).
// OLD: kedalion/packages/view-agents/src/server.ts L330-420 (refresh), server/notify.ts, server/file-status.ts.
import type { ModuleContext } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { AgentsService } from "./g15";

export interface AgentsRuntime {
  service: AgentsService;
  refresh(reason: string): Promise<void>;
  quitGuard(): string | undefined;
  stop(): Promise<void>;
}

export function createAgentsRuntime(_mctx: ModuleContext): Promise<AgentsRuntime> {
  return notImplemented("g16");
}
