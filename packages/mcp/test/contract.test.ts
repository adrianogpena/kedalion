import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tool } from "@kedalion/contract";
import { defineModule } from "@kedalion/core";
import { z } from "zod";
import type { ToolCtx } from "../src/context";
import { createToolHarness } from "../src/testing";
import { createTransport } from "../src/transport";

interface Step {
  name: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}
const steps = (JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "claude-handshake.json"), "utf8")) as { steps: Step[] }).steps;

const echo = tool<ToolCtx, z.ZodObject<any>>({
  name: "echo",
  title: "Echo",
  description: "Echoes the text back.",
  input: z.object({ text: z.string() }),
  annotations: { readOnlyHint: true },
  handler: (_c, a: any) => `echo: ${a.text}`,
});

const TOKEN = "recorded-token";

function replay() {
  const h = createToolHarness([defineModule({ id: "data", tools: [echo] })]);
  const handler = createTransport({ host: h.host, token: () => TOKEN, agentTools: () => true, version: () => "1.2.3", startedAt: 1 });
  return async (name: string) => {
    const s = steps.find((x) => x.name === name)!;
    const url = new URL(`http://127.0.0.1:9${s.path}`);
    const headers = { ...s.headers, authorization: s.headers.authorization!.replace("<token>", TOKEN) };
    const res = await handler(
      new Request(url, { method: s.method, headers, body: s.body === null ? undefined : JSON.stringify(s.body) }),
      url,
    );
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as any) : null };
  };
}

describe("recorded Claude Code handshake", () => {
  test("every step carries the recorded real headers", () => {
    for (const s of steps) {
      expect(s.headers["user-agent"]).toMatch(/^claude-code\//);
      expect(s.headers.authorization).toBe("Bearer <token>");
    }
  });

  test("server/discover probe gets Method not found and the client falls back", async () => {
    const send = replay();
    const r = await send("discover-probe");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ jsonrpc: "2.0", id: "server-discover-probe-1", error: { code: -32601, message: "Method not found: server/discover" } });
  });

  test("initialize negotiates the offered version", async () => {
    const send = replay();
    const r = await send("initialize");
    expect(r.status).toBe(200);
    expect(r.json.id).toBe(0);
    expect(r.json.result.protocolVersion).toBe("2025-11-25");
    expect(r.json.result.capabilities).toEqual({ tools: {} });
    expect(r.json.result.serverInfo).toEqual({ name: "kedalion-data", version: "1.2.3" });
  });

  test("notifications/initialized answers 202 and the standalone GET stream is refused with 405", async () => {
    const send = replay();
    expect((await send("initialized")).status).toBe(202);
    expect((await send("standalone-stream")).status).toBe(405);
  });

  test("tools/list lists echo with its input schema", async () => {
    const send = replay();
    const r = await send("tools-list");
    expect(r.json.id).toBe(1);
    expect(r.json.result.tools).toHaveLength(1);
    const t = r.json.result.tools[0];
    expect(t.name).toBe("echo");
    expect(t.inputSchema.type).toBe("object");
    expect(t.inputSchema.required).toEqual(["text"]);
    expect(t.annotations.readOnlyHint).toBe(true);
  });

  test("tools/call returns the text content", async () => {
    const send = replay();
    const r = await send("tools-call");
    expect(r.json).toEqual({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "echo: hi" }] } });
  });

  test("notifications/cancelled answers 202", async () => {
    const send = replay();
    expect((await send("cancelled")).status).toBe(202);
  });
});
