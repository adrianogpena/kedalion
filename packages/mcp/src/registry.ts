import { AppError, toolJsonSchema, validateArgs } from "@kedalion/contract";
import type { z } from "zod";
import type { AnyTool, ModuleContext } from "@kedalion/core";
import { MCP_SERVERS } from "./config";
import { resolveProject, type ToolCaller, type ToolCtx } from "./context";

export const TEXT_CAP = 20_000;
export const DEFAULT_HINT = "Ask for less output.";

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export interface McpContent {
  type: string;
  [k: string]: unknown;
}
export interface CallResult {
  content: McpContent[];
  isError?: boolean;
}

/** A handler may return a string, `{text, hint}` (hint names the narrowing argument), `{content}` (images) or any JSON value. */
export interface CallOptions {
  launchId: string | null;
  rpcId: string | number | null;
  signal?: AbortSignal;
}

export interface RegistryHost {
  serverOf(tool: AnyTool): string;
  tools(key: string): AnyTool[];
  list(key: string): unknown[];
  call(key: string, name: unknown, args: unknown, opts: CallOptions): Promise<CallResult>;
  cancel(launchId: string | null, rpcId: string | number): void;
  callerOf(launchId: string | null): ToolCaller;
}

const inFlight = new Map<string, string>();
let flightSeq = 0;

/** Names of in-flight calls of acting tools (those with `quitGuard`): they block quit. */
export function inFlightActing(): string[] {
  return [...inFlight.values()];
}

const article = (t: string) => (/^[aeiou]/.test(t) ? `an ${t}` : `a ${t}`);

export function argErrorText(tool: AnyTool, args: unknown): string {
  const r = tool.input.safeParse(args ?? {});
  if (r.success) return "";
  const valid = Object.keys(tool.input.shape).join(", ") || "(none)";
  return (r.error.issues as z.core.$ZodIssue[])
    .map((i) => {
      const k = i.path.join(".");
      if (i.code === "unrecognized_keys") {
        return `Unknown argument ${i.keys.map((x: string) => [...i.path, x].join(".")).join(", ")}. Valid: ${valid}`;
      }
      if (i.code === "invalid_type") {
        const input = i.path.reduce<unknown>((o, seg) => (o as Record<PropertyKey, unknown> | undefined)?.[seg], args);
        return input === undefined ? `Missing argument: ${k}` : `Argument ${k} must be ${article(String(i.expected))}`;
      }
      if (i.code === "invalid_value") return `Argument ${k} must be one of: ${i.values.map(String).join(", ")}`;
      return k ? `Argument ${k}: ${i.message}` : i.message;
    })
    .join("; ");
}

function textOf(value: unknown): { text: string; hint: string } | { content: McpContent[] } {
  if (typeof value === "string") return { text: value, hint: DEFAULT_HINT };
  if (value && typeof value === "object") {
    const o = value as { text?: unknown; hint?: unknown; content?: unknown };
    if (Array.isArray(o.content)) return { content: o.content as McpContent[] };
    if (typeof o.text === "string") return { text: o.text, hint: typeof o.hint === "string" ? o.hint : DEFAULT_HINT };
  }
  return { text: value === undefined ? "" : JSON.stringify(value), hint: DEFAULT_HINT };
}

export function capText(text: string, hint: string): string {
  if (text.length <= TEXT_CAP) return text;
  const tail = `\n... [cut: ${TEXT_CAP} of ${text.length} chars] ${hint}`;
  return text.slice(0, Math.max(0, TEXT_CAP - tail.length)) + tail;
}

export function createRegistryHost(mctx: ModuleContext): RegistryHost {
  const byKey = new Map<string, AnyTool[]>([
    [MCP_SERVERS.data, []],
    [MCP_SERVERS.browser, []],
  ]);
  const keyOfTool = new Map<AnyTool, string>();
  for (const m of mctx.registry.modules) {
    const key = m.id === "browser" ? MCP_SERVERS.browser : MCP_SERVERS.data;
    for (const t of m.tools) {
      byKey.get(key)!.push(t);
      keyOfTool.set(t, key);
    }
  }
  const controllers = new Map<string, AbortController>();
  const callerLabel = (launchId: string | null) => launchId ?? "anonymous";
  const callerOf = (launchId: string | null): ToolCaller => ({
    launchId,
    projectId: launchId ? resolveProject(launchId) : null,
  });
  const dbSafe = (what: string, fn: () => void) => {
    try {
      fn();
    } catch (e) {
      mctx.log.warn(`tool_call ${what} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return {
    serverOf: (tool) => keyOfTool.get(tool) ?? MCP_SERVERS.data,
    tools: (key) => byKey.get(key) ?? [],
    callerOf,
    list: (key) =>
      (byKey.get(key) ?? []).map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: toolJsonSchema(t),
        annotations: { ...t.annotations, title: t.title },
      })),
    cancel(launchId, rpcId) {
      controllers.get(`${callerLabel(launchId)}\0${rpcId}`)?.abort();
    },
    async call(key, name, args, opts) {
      if (typeof name !== "string" || name === "") throw new RpcError(-32602, "Missing tool name");
      const tool = (byKey.get(key) ?? []).find((t) => t.name === name);
      if (!tool) throw new RpcError(-32602, `Unknown tool: ${name}`);
      if (args !== undefined && (args === null || typeof args !== "object" || Array.isArray(args))) {
        throw new RpcError(-32602, "Arguments must be an object");
      }
      const caller = callerOf(opts.launchId);
      const label = callerLabel(opts.launchId);
      const callId = crypto.randomUUID();
      const started = Date.now();
      const ac = new AbortController();
      const ckey = opts.rpcId === null ? undefined : `${label}\0${opts.rpcId}`;
      if (ckey) controllers.set(ckey, ac);
      const onAbort = () => ac.abort();
      opts.signal?.addEventListener("abort", onAbort);
      const flight = tool.quitGuard ? `${tool.name}#${++flightSeq}` : undefined;
      if (flight) inFlight.set(flight, tool.name);
      dbSafe("insert", () =>
        mctx.db.run("insert into tool_call (id, at, tool, caller, ms, ok, chars) values (?, ?, ?, ?, 0, 0, 0)", [callId, started, name, label]),
      );
      let result: CallResult;
      try {
        const v = validateArgs(tool, args);
        if (!v.ok) {
          result = { isError: true, content: [{ type: "text", text: `invalid_args: ${argErrorText(tool, args)}` }] };
        } else {
          const ctx: ToolCtx = { mctx, callId, signal: ac.signal, caller, log: mctx.log };
          const out = textOf(await tool.handler(ctx, v.args));
          result = "content" in out
            ? { content: out.content }
            : { content: [{ type: "text", text: capText(out.text, out.hint) }] };
        }
      } catch (e) {
        const text = e instanceof AppError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e);
        if (!(e instanceof AppError)) mctx.log.warn(`tool ${name} threw: ${text}`);
        result = { isError: true, content: [{ type: "text", text }] };
      } finally {
        opts.signal?.removeEventListener("abort", onAbort);
        if (ckey && controllers.get(ckey) === ac) controllers.delete(ckey);
        if (flight) inFlight.delete(flight);
      }
      const chars = result.content.reduce((n, c) => n + (typeof c.text === "string" ? c.text.length : 0), 0);
      dbSafe("update", () =>
        mctx.db.run("update tool_call set ms = ?, ok = ?, chars = ? where id = ?", [Date.now() - started, result.isError ? 0 : 1, chars, callId]),
      );
      return result;
    },
  };
}
