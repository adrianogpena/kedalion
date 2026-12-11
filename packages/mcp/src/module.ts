import { join } from "node:path";
import { coreHost, defineModule, type UnauthHandler } from "@kedalion/core";
import { writeMcpConfig } from "./config";
import { createRegistryHost, inFlightActing } from "./registry";
import { bindStatus } from "./status";
import { newMcpToken } from "./token";
import { createTransport } from "./transport";

let transport: UnauthHandler | undefined;

/** Mount in the server deps: `unauthenticated: { ...mcpMount }`. Answers 503 until `start` ran. */
export const mcpMount: Record<string, UnauthHandler> = {
  "/mcp/*": (req, url) =>
    transport ? transport(req, url) : new Response('{"error":"Starting"}', { status: 503, headers: { "Content-Type": "application/json" } }),
};

let currentToken: string | undefined;

/** The bearer token of this run (set in `start`); the agents launcher puts it in `KEDALION_MCP_TOKEN`. */
export function mcpToken(): string | undefined {
  return currentToken;
}

/** The file `writeMcpConfig` writes. */
export function mcpConfigFile(home: string): string {
  return join(home, "mcp.json");
}

const agentToolsOn = (cfg: Record<string, unknown>) => (cfg.browser as { agentTools?: unknown } | undefined)?.agentTools !== false;

export const mcpModule = defineModule({
  id: "mcp",
  quitGuard() {
    const names = inFlightActing();
    return names.length ? `Agent tool calls are running: ${names.join(", ")}` : undefined;
  },
  async start(mctx) {
    const token = newMcpToken();
    currentToken = token;
    const host = createRegistryHost(mctx);
    const version = () => {
      try {
        return String(coreHost.get().info().version ?? "0");
      } catch {
        return "0";
      }
    };
    transport = createTransport({
      host,
      token: () => token,
      agentTools: () => agentToolsOn(mctx.config.get()),
      version,
      startedAt: Date.now(),
    });
    bindStatus({ url: () => mctx.ctx.origin(), host, db: mctx.db });
    try {
      await writeMcpConfig(mctx.home, mctx.ctx.origin(), agentToolsOn(mctx.config.get()));
    } catch (e) {
      mctx.log.warn(`mcp.json not written: ${e instanceof Error ? e.message : String(e)}`);
    }
  },
});
