import { safeEqual, type UnauthHandler } from "@kedalion/core";
import { MCP_SERVERS } from "./config";
import { launchStartedAt } from "./context";
import { RpcError, type RegistryHost } from "./registry";
import { instructionsFor } from "./status";

export const MCP_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const SESSION_HEADER = "x-kedalion-session";

export interface TransportDeps {
  host: RegistryHost;
  token(): string;
  agentTools(): boolean;
  version(): string;
  /** Epoch ms of this app start, for the stale-launch text. */
  startedAt: number;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
const accepted = () => new Response(null, { status: 202 });
const rpcError = (id: unknown, code: number, message: string) => json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

const PATH_KEYS: Record<string, string> = { "/mcp/data": MCP_SERVERS.data, "/mcp/browser": MCP_SERVERS.browser };

/** The `/mcp/*` handler for core's `unauthenticated` map; the bearer is the MCP token. */
export function createTransport(deps: TransportDeps): UnauthHandler {
  return async (req, url) => {
    const key = PATH_KEYS[url.pathname];
    if (!key) return json({ error: "Not found" }, 404);

    const m = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "");
    if (!m || !safeEqual(m[1]!, deps.token())) {
      const launch = req.headers.get(SESSION_HEADER);
      const began = launch && m ? launchStartedAt(launch) : null;
      const stale = began !== null && began < deps.startedAt;
      return json({ error: stale ? "401: Kedalion restarted, resume the session" : "Unauthorized" }, 401, {
        "WWW-Authenticate": "Bearer",
      });
    }
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, { Allow: "POST" });
    if (key === MCP_SERVERS.browser && !deps.agentTools()) {
      return json({ error: "The browser agent tools are off." }, 403);
    }

    let msg: unknown;
    try {
      msg = JSON.parse(await req.text());
    } catch {
      return rpcError(null, -32700, "Parse error");
    }
    if (!isObj(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return rpcError(isObj(msg) ? msg.id : null, -32600, "Invalid request");
    }
    const { method, id } = msg;
    const launchId = req.headers.get(SESSION_HEADER) || null;
    if (method.startsWith("notifications/") || id === undefined) {
      if (method === "notifications/cancelled" && isObj(msg.params)) {
        const rid = msg.params.requestId;
        if (typeof rid === "string" || typeof rid === "number") deps.host.cancel(launchId, rid);
      }
      return accepted();
    }
    if (msg.params !== undefined && !isObj(msg.params)) return rpcError(id, -32602, "Invalid params");
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const reply = (result: unknown) => json({ jsonrpc: "2.0", id, result });

    try {
      switch (method) {
        case "ping":
          return reply({});
        case "initialize": {
          const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
          const version = (MCP_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_VERSIONS[0];
          const text = instructionsFor(key, deps.host.callerOf(launchId).projectId);
          return reply({
            protocolVersion: version,
            capabilities: { tools: {} },
            serverInfo: { name: key, version: deps.version() },
            ...(text ? { instructions: text } : {}),
          });
        }
        case "tools/list":
          return reply({ tools: deps.host.list(key) });
        case "tools/call": {
          const rid = typeof id === "string" || typeof id === "number" ? id : null;
          return reply(await deps.host.call(key, params.name, params.arguments, { launchId, rpcId: rid, signal: req.signal }));
        }
        default:
          return rpcError(id, -32601, `Method not found: ${method}`);
      }
    } catch (e) {
      if (e instanceof RpcError) return rpcError(id, e.code, e.message);
      throw e;
    }
  };
}
