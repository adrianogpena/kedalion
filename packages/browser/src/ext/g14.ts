// g14: Jira and Zephyr tools, integration settings, instructions text.
// Implemented in ../integrations/ (settings, jira, zephyr, instructions); this file is the exported surface.
// Spec: browser.md L233-244 (§ Jira and Zephyr tools), L74-76 (§ Instructions text), L225-228 (instructions paragraph of site knowledge),
// L349-369 (§ Settings: `integrations.*` rows). Real: mcp/src/status.ts:8 `setInstructions(key, fn(projectId))` (g17 calls it).
import type { AnyTool } from "@kedalion/core";
import { BROWSER_INSTRUCTIONS } from "../integrations/instructions";
import { createJiraTools } from "../integrations/jira";
import { integrationsSettings as buildIntegrationsSettings } from "../integrations/settings";
import { createZephyrTools } from "../integrations/zephyr";
import type { PageToolDeps } from "../types";

export { docxText, newestPerFamily } from "../integrations/jira";
export { globToRegExp, hostMatches, keyFromUrl, readIntegrationsConfig } from "../integrations/settings";
export type { IntegrationsConfig } from "../integrations/settings";

/** Settings group for the integrations rows: `{ integrations: { jira: {...}, zephyr: {...} } }` (nested groups, `.prefault({})` like agents). */
export function integrationsSettings(): import("@kedalion/contract").GroupShape {
  return buildIntegrationsSettings();
}
/** jira_attachments, zephyr_cycle. `config` returns the config snapshot (`config.integrations.<jira|zephyr>.<key>`). */
export function createIntegrationTools(config: () => Record<string, unknown>, deps: PageToolDeps): AnyTool[] {
  return [...createJiraTools(config, deps), ...createZephyrTools(config, deps)] as AnyTool[];
}
/** The `kedalion-browser` server instructions text. */
export function browserInstructions(_projectId: string | null): string {
  return BROWSER_INSTRUCTIONS;
}
