import type { Db } from "@kedalion/core";
import { MCP_SERVERS } from "./config";
import type { RegistryHost } from "./registry";

const instructions = new Map<string, (projectId: string | null) => string>();

/** `data` and `browser` register the `instructions` text of their server key; the text may depend on the caller's project. */
export function setInstructions(key: string, fn: (projectId: string | null) => string): void {
  instructions.set(key, fn);
}

export const instructionsFor = (key: string, projectId: string | null): string => instructions.get(key)?.(projectId) ?? "";

export interface McpStatus {
  url: string;
  servers: { key: string; tools: number }[];
  calls: { total: number; failed: number };
}

interface Bound {
  url: () => string;
  host: RegistryHost;
  db: Db;
}
let bound: Bound | undefined;

export function bindStatus(b: Bound): void {
  bound = b;
}

/** For `data.mcp.status`. */
export function mcpStatus(): McpStatus {
  if (!bound) return { url: "", servers: [], calls: { total: 0, failed: 0 } };
  const row = bound.db.get<{ total: number; failed: number | null }>("select count(*) as total, sum(ok = 0) as failed from tool_call");
  return {
    url: `${bound.url()}/mcp`,
    servers: [MCP_SERVERS.data, MCP_SERVERS.browser].map((key) => ({ key, tools: bound!.host.tools(key).length })),
    calls: { total: row?.total ?? 0, failed: row?.failed ?? 0 },
  };
}
