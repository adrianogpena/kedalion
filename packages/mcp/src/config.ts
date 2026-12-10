import { join } from "node:path";
import { writeJson } from "@kedalion/platform/json-file";

export const MCP_SERVERS = { data: "kedalion-data", browser: "kedalion-browser" } as const;
const ORIGIN_RE = /^https?:\/\/[^/]+$/;

export function buildMcpConfig(origin: string, agentTools: boolean): unknown {
  if (!ORIGIN_RE.test(origin)) throw new Error(`Invalid origin for mcp.json: ${origin}`);
  const headers = {
    Authorization: "Bearer ${KEDALION_MCP_TOKEN}",
    "X-Kedalion-Session": "${KEDALION_SESSION_ID}",
  };
  const mcpServers: Record<string, unknown> = {
    [MCP_SERVERS.data]: { type: "http", url: `${origin}/mcp/data`, headers },
  };
  if (agentTools) mcpServers[MCP_SERVERS.browser] = { type: "http", url: `${origin}/mcp/browser`, headers: { ...headers } };
  return { mcpServers };
}

/** Writes `<home>/mcp.json`: placeholders only, no secret. */
export async function writeMcpConfig(home: string, origin: string, agentTools: boolean): Promise<string> {
  const file = join(home, "mcp.json");
  await writeJson(file, buildMcpConfig(origin, agentTools));
  return file;
}
