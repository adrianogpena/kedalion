import type { AgentAccount } from "../types";

/** Variables of an enclosing Claude Code session that must not leak into a launched one (compared case-insensitively; `CLAUDE_CODE_*` is removed by prefix). */
export const SCRUBBED_ENV = ["COLORTERM", "CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT"] as const;
const SCRUBBED = new Set<string>(SCRUBBED_ENV);

/** Inherited env minus the scrub list and every `KEDALION_*`, plus `COLORTERM=truecolor`, `CLAUDE_CONFIG_DIR` (non-default accounts only), `KEDALION_MCP_TOKEN` and `KEDALION_SESSION_ID` (= launch id). */
export function claudeEnv(
  account: Pick<AgentAccount, "dir" | "isDefault">,
  base: NodeJS.ProcessEnv,
  opts: { mcpToken?: string; launchId: string },
): NodeJS.ProcessEnv {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    const up = k.toUpperCase();
    if (SCRUBBED.has(up) || up.startsWith("CLAUDE_CODE_") || up.startsWith("KEDALION_")) continue;
    env[k] = v;
  }
  env.COLORTERM = "truecolor";
  for (const k of Object.keys(env)) if (k.toUpperCase() === "CLAUDE_CONFIG_DIR") delete env[k];
  if (!account.isDefault) env.CLAUDE_CONFIG_DIR = account.dir;
  if (opts.mcpToken) env.KEDALION_MCP_TOKEN = opts.mcpToken;
  env.KEDALION_SESSION_ID = opts.launchId;
  return env;
}
