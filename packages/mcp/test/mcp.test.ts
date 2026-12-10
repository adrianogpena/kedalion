import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tool, AppError } from "@kedalion/contract";
import { defineModule } from "@kedalion/core";
import { z } from "zod";
import { buildMcpConfig, writeMcpConfig } from "../src/config";
import { setLaunchStartResolver, type ToolCtx } from "../src/context";
import { TEXT_CAP, inFlightActing } from "../src/registry";
import { setInstructions } from "../src/status";
import { createToolHarness } from "../src/testing";
import { mcpToken, newMcpToken } from "../src/token";
import { createTransport } from "../src/transport";

let release: () => void = () => {};
let seenSignal: AbortSignal | undefined;

const echo = tool<ToolCtx, z.ZodObject<any>>({
  name: "echo",
  title: "Echo",
  description: "Echoes",
  input: z.object({ text: z.string(), mode: z.enum(["a", "b"]).optional() }),
  annotations: { readOnlyHint: true },
  handler: (_c, a: any) => `echo ${a.text}`,
});
const big = tool<ToolCtx, z.ZodObject<any>>({
  name: "big",
  title: "Big",
  description: "Big",
  input: z.object({}),
  annotations: { readOnlyHint: true },
  handler: () => ({ text: "x".repeat(50_000), hint: "Pass maxRows." }),
});
const boom = tool<ToolCtx, z.ZodObject<any>>({
  name: "boom",
  title: "Boom",
  description: "Boom",
  input: z.object({}),
  annotations: { readOnlyHint: true },
  handler: () => {
    throw new AppError("invalid", "no_connection", "No connection given.");
  },
});
const slow = tool<ToolCtx, z.ZodObject<any>>({
  name: "slow",
  title: "Slow",
  description: "Slow",
  input: z.object({}),
  annotations: { readOnlyHint: false },
  quitGuard: () => undefined,
  handler: (ctx) => {
    seenSignal = ctx.signal;
    return new Promise<string>((res) => {
      release = () => res("done");
      ctx.signal.addEventListener("abort", () => res("aborted"));
    });
  },
});
const snap = tool<ToolCtx, z.ZodObject<any>>({
  name: "browser_snapshot",
  title: "Snap",
  description: "Snap",
  input: z.object({}),
  annotations: { readOnlyHint: true },
  handler: () => "page",
});

const dataMod = defineModule({ id: "data", tools: [echo, big, boom, slow] });
const browserMod = defineModule({ id: "browser", tools: [snap] });

function setup(agentTools = true) {
  const h = createToolHarness([dataMod, browserMod]);
  const token = "tok";
  const handler = createTransport({ host: h.host, token: () => token, agentTools: () => agentTools, version: () => "9.9", startedAt: 1000 });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}, init: RequestInit = {}) =>
    handler(
      new Request(`http://127.0.0.1:1${path}`, {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
        headers: { authorization: `Bearer ${token}`, ...headers },
        ...init,
      }),
      new URL(`http://127.0.0.1:1${path}`),
    );
  const rpc = async (method: string, params?: unknown, id: number | string = 1, path = "/mcp/data", headers = {}) =>
    (await (await post(path, { jsonrpc: "2.0", id, method, params }, headers)).json()) as any;
  return { h, handler, post, rpc, token };
}

describe("transport check order", () => {
  test("path 404, bearer 401, method 405, browser 403", async () => {
    const { handler, post } = setup(false);
    const u = (p: string) => new URL(`http://x${p}`);
    const r404 = await handler(new Request("http://x/mcp/other", { method: "GET" }), u("/mcp/other"));
    expect(r404.status).toBe(404);
    expect(await r404.json()).toEqual({ error: "Not found" });

    const r401 = await handler(new Request("http://x/mcp/data", { method: "GET", headers: { authorization: "Bearer nope" } }), u("/mcp/data"));
    expect(r401.status).toBe(401);
    expect(r401.headers.get("www-authenticate")).toBe("Bearer");
    expect(await r401.json()).toEqual({ error: "Unauthorized" });
    expect((await handler(new Request("http://x/mcp/data", { method: "POST" }), u("/mcp/data"))).status).toBe(401);

    const r405 = await handler(new Request("http://x/mcp/data", { method: "GET", headers: { authorization: "Bearer tok" } }), u("/mcp/data"));
    expect(r405.status).toBe(405);
    expect(r405.headers.get("allow")).toBe("POST");
    expect(await r405.json()).toEqual({ error: "Method not allowed" });

    const r403 = await post("/mcp/browser", {});
    expect(r403.status).toBe(403);
    expect(await r403.json()).toEqual({ error: "The browser agent tools are off." });
    const bad = await handler(new Request("http://x/mcp/browser", { method: "GET", headers: { authorization: "Bearer nope" } }), u("/mcp/browser"));
    expect(bad.status).toBe(401);
    const get = await handler(new Request("http://x/mcp/browser", { method: "GET", headers: { authorization: "Bearer tok" } }), u("/mcp/browser"));
    expect(get.status).toBe(405);
  });

  test("stale launch text when the launch began before this start", async () => {
    setLaunchStartResolver((id) => (id === "old" ? 5 : id === "new" ? 5000 : null));
    const { post } = setup();
    const stale = await post("/mcp/data", {}, { authorization: "Bearer other", "x-kedalion-session": "old" });
    expect(await stale.json()).toEqual({ error: "401: Kedalion restarted, resume the session" });
    const fresh = await post("/mcp/data", {}, { authorization: "Bearer other", "x-kedalion-session": "new" });
    expect(await fresh.json()).toEqual({ error: "Unauthorized" });
    setLaunchStartResolver(() => null);
  });
});

describe("json-rpc", () => {
  test("errors", async () => {
    const { post, rpc } = setup();
    expect((await (await post("/mcp/data", "{")).json()).error.code).toBe(-32700);
    expect((await (await post("/mcp/data", [1])).json()).error.code).toBe(-32600);
    expect((await (await post("/mcp/data", { jsonrpc: "1.0", id: 1, method: "x" })).json()).error.code).toBe(-32600);
    expect((await rpc("tools/list", 5)).error).toEqual({ code: -32602, message: "Invalid params" });
    expect((await rpc("nope")).error).toEqual({ code: -32601, message: "Method not found: nope" });
    expect((await rpc("tools/call", { name: "ghost" })).error).toEqual({ code: -32602, message: "Unknown tool: ghost" });
    expect((await rpc("tools/call", {})).error.message).toBe("Missing tool name");
    expect((await rpc("tools/call", { name: "echo", arguments: [] })).error.message).toBe("Arguments must be an object");
    expect((await rpc("ping")).result).toEqual({});
  });

  test("notifications and responses answer 202", async () => {
    const { post } = setup();
    expect((await post("/mcp/data", { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await post("/mcp/data", { jsonrpc: "2.0", id: 3, method: "notifications/x" })).status).toBe(202);
    expect((await post("/mcp/data", { jsonrpc: "2.0", method: "tools/list" })).status).toBe(202);
  });

  test("initialize echoes an offered version, else the newest", async () => {
    const { rpc } = setup();
    setInstructions("kedalion-data", () => "Be careful.");
    for (const v of ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]) {
      expect((await rpc("initialize", { protocolVersion: v })).result.protocolVersion).toBe(v);
    }
    const r = (await rpc("initialize", { protocolVersion: "1999-01-01" })).result;
    expect(r.protocolVersion).toBe("2025-11-25");
    expect(r.capabilities).toEqual({ tools: {} });
    expect(r.serverInfo).toEqual({ name: "kedalion-data", version: "9.9" });
    expect(r.instructions).toBe("Be careful.");
    expect((await rpc("initialize", {}, 1, "/mcp/browser")).result.serverInfo.name).toBe("kedalion-browser");
  });

  test("handshake: initialize, initialized, tools/list, tools/call", async () => {
    const { post, rpc } = setup();
    await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } });
    expect((await post("/mcp/data", { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const list = (await rpc("tools/list")).result.tools;
    expect(list.map((t: any) => t.name)).toEqual(["echo", "big", "boom", "slow"]);
    expect(list[0].inputSchema.type).toBe("object");
    expect(list[0].annotations.readOnlyHint).toBe(true);
    expect((await rpc("tools/list", undefined, 2, "/mcp/browser")).result.tools.map((t: any) => t.name)).toEqual(["browser_snapshot"]);
    expect((await rpc("tools/call", { name: "echo", arguments: { text: "hi" } })).result).toEqual({ content: [{ type: "text", text: "echo hi" }] });
  });
});

describe("tool wrapper", () => {
  test("invalid_args texts are tool results", async () => {
    const { h } = setup();
    const t = async (args: unknown) => {
      const r = await h.call("echo", args);
      expect(r.isError).toBe(true);
      return h.text(r);
    };
    expect(await t({})).toBe("invalid_args: Missing argument: text");
    expect(await t({ text: 3 })).toBe("invalid_args: Argument text must be a string");
    expect(await t({ text: "x", mode: "c" })).toBe("invalid_args: Argument mode must be one of: a, b");
    expect(await t({ text: "x", extra: 1 })).toBe("invalid_args: Unknown argument extra. Valid: text, mode");
  });

  test("AppError becomes code: message", async () => {
    const { h } = setup();
    const r = await h.call("boom");
    expect(r.isError).toBe(true);
    expect(h.text(r)).toBe("no_connection: No connection given.");
  });

  test("text cap keeps 20000 chars and ends with the hint", async () => {
    const { h } = setup();
    const text = h.text(await h.call("big"));
    expect(text.length).toBe(TEXT_CAP);
    expect(text.endsWith("\n... [cut: 20000 of 50000 chars] Pass maxRows.")).toBe(true);
  });

  test("tool_call row is inserted at start and updated at the end", async () => {
    const { h } = setup();
    const p = h.call("slow", {}, { launchId: "L1", rpcId: 7 });
    await Promise.resolve();
    const open = h.mctx.db.all<any>("select * from tool_call");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ tool: "slow", caller: "L1", ms: 0, ok: 0, chars: 0 });
    expect(inFlightActing()).toEqual(["slow"]);
    release();
    expect(h.text(await p)).toBe("done");
    const row = h.mctx.db.get<any>("select * from tool_call");
    expect(row).toMatchObject({ tool: "slow", ok: 1, chars: 4 });
    expect(row.id).toHaveLength(36);
    expect(inFlightActing()).toEqual([]);
    await h.call("boom");
    expect(h.mctx.db.get<any>("select ok, caller from tool_call where tool = 'boom'")).toEqual({ ok: 0, caller: "anonymous" });
  });

  test("notifications/cancelled aborts the handler signal", async () => {
    const { h, post } = setup();
    const p = h.call("slow", {}, { launchId: "L2", rpcId: 11 });
    await post("/mcp/data", { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 11 } }, { "x-kedalion-session": "L2" });
    expect(h.text(await p)).toBe("aborted");
    expect(seenSignal?.aborted).toBe(true);
  });

  test("a closing request socket aborts the call", async () => {
    const { h } = setup();
    const ac = new AbortController();
    const p = h.call("slow", {}, { signal: ac.signal, rpcId: 12 });
    ac.abort();
    expect(h.text(await p)).toBe("aborted");
  });
});

describe("token and config", () => {
  test("token is 64 hex and changes per start", () => {
    const a = newMcpToken();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(mcpToken()).toBe(a);
    expect(newMcpToken()).not.toBe(a);
  });

  test("config holds placeholders only; browser left out when off", async () => {
    const headers = { Authorization: "Bearer ${KEDALION_MCP_TOKEN}", "X-Kedalion-Session": "${KEDALION_SESSION_ID}" };
    const home = mkdtempSync(join(tmpdir(), "kd-mcp-"));
    await writeMcpConfig(home, "http://127.0.0.1:5000", true);
    expect(JSON.parse(readFileSync(join(home, "mcp.json"), "utf8"))).toEqual({
      mcpServers: {
        "kedalion-data": { type: "http", url: "http://127.0.0.1:5000/mcp/data", headers },
        "kedalion-browser": { type: "http", url: "http://127.0.0.1:5000/mcp/browser", headers },
      },
    });
    const off = buildMcpConfig("http://127.0.0.1:5000", false) as any;
    expect(Object.keys(off.mcpServers)).toEqual(["kedalion-data"]);
    expect(() => buildMcpConfig("http://127.0.0.1:5000/x", true)).toThrow();
  });
});
