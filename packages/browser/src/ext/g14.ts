// g14: Jira and Zephyr tools, integration settings, instructions text.
// Spec: browser.md L233-244 (§ Jira and Zephyr tools), L74-76 (§ Instructions text), L225-228 (instructions paragraph of site knowledge),
// L349-369 (§ Settings: `integrations.*` rows). Real: mcp/src/status.ts:8 `setInstructions(key, fn(projectId))` (g17 calls it).
// OLD: kedalion/packages/view-browser/src/server/mcp/tools-jira.ts, tools-zephyr.ts, instructions.ts, config.ts.
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g42-browser-tools-jira.md.
import type { AnyTool } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { PageToolDeps } from "../types";

/** Settings group for the integrations rows (flat keys if nested groups are rejected). */
export function integrationsSettings(): import("@kedalion/contract").GroupShape {
  return notImplemented("g14");
}
/** jira_attachments, zephyr_cycle. */
export function createIntegrationTools(_config: () => Record<string, unknown>, _deps: PageToolDeps): AnyTool[] {
  return notImplemented("g14");
}
/** The `kedalion-browser` server instructions text. */
export function browserInstructions(_projectId: string | null): string {
  return notImplemented("g14");
}
