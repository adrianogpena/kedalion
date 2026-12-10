// browser_breakpoint_*, browser_debugger_*, browser_scripts, browser_trace_*. Spec: browser.md L135-149.
import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type CdpClient, type CdpSession, previewValue } from "@kedalion/cdp";
import { tool } from "@kedalion/contract";
import type { AnyTool } from "@kedalion/core";
import type { ToolCtx } from "@kedalion/mcp/context";
import { z } from "zod";
import { describeEval } from "../ext/g7";
import { browserError } from "../ext/g1";
import { getBrowserService } from "../holder";
import type { PageToolDeps, TabRecord } from "../types";
import { type DebugState, type PausedState, breakpointCondition, filterScripts, resolveScriptUrl } from "./state";
import { type TraceEvent, formatTraceSummary, summarizeTrace } from "./trace";

const MAX_FRAMES = 10;
const MAX_SCOPE_VARS = 20;
const MAX_GLOBAL_VARS = 10;
const MAX_SCRIPT_ROWS = 100;
const MAX_SOURCE_CHARS = 20_000;
const EVAL_TIMEOUT_MS = 10_000;
const MB = 1024 * 1024;
const MAX_SUMMARY_BYTES = 200 * MB;
const STEPS = { resume: "Debugger.resume", over: "Debugger.stepOver", into: "Debugger.stepInto", out: "Debugger.stepOut" } as const;
const EXCEPTION_MODES = ["uncaught", "all", "none"] as const;

export interface DebugToolOptions {
  /** Wait for a pause after browser_debugger_pause (default 3000). */
  pauseWaitMs?: number;
  /** Longest wait for a step to settle (default 3000). */
  settleMaxMs?: number;
  /** Quiet time after a resume before it counts as running (default 300). */
  resumeGraceMs?: number;
  /** Quiet time after a step before it counts as unchanged (default 1000). */
  stepGraceMs?: number;
  /** Trace stop timeout (default 60000). */
  traceTimeoutMs?: number;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(browserError("timeout", message)), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const tabArg = z.string().optional().describe("Tab id from browser_tabs; default the active tab.");
const exceptionsArg = z.enum(EXCEPTION_MODES).optional().describe("Pause on exceptions: uncaught, all or none (applies to the tab until changed).");

const frameLine = (f: any, i: number) =>
  `#${i} ${f.functionName || "(anonymous)"}  ${f.url || `script ${f.location?.scriptId}`}:${(f.location?.lineNumber ?? 0) + 1}:${(f.location?.columnNumber ?? 0) + 1}`;

const scopeTitle = (s: any) => (s.type === "local" ? "Locals" : `${s.type[0].toUpperCase()}${s.type.slice(1)} scope${s.name ? ` (${s.name})` : ""}`);

async function describePaused(session: CdpSession, p: PausedState): Promise<string> {
  const lines = [`Paused: ${p.reason}${p.hitBreakpoints.length ? ` (breakpoints ${p.hitBreakpoints.join(", ")})` : ""}`, "Call stack:"];
  p.callFrames.slice(0, MAX_FRAMES).forEach((f, i) => lines.push(frameLine(f, i)));
  if (p.callFrames.length > MAX_FRAMES) lines.push(`... ${p.callFrames.length - MAX_FRAMES} more frames`);
  const top = p.callFrames[0];
  if (top?.this) lines.push(`this = ${previewValue(top.this)}`);
  for (const scope of (top?.scopeChain ?? []) as any[]) {
    if (!scope.object?.objectId) continue;
    const props = await withTimeout(
      Promise.resolve(session.send("Runtime.getProperties", { objectId: scope.object.objectId, ownProperties: true, generatePreview: true })),
      EVAL_TIMEOUT_MS,
      `Reading the ${scope.type} scope timed out`,
    ).catch(() => undefined);
    const cap = scope.type === "global" ? MAX_GLOBAL_VARS : MAX_SCOPE_VARS;
    const all = ((props?.result ?? []) as any[]).filter((x) => x.value);
    const vars = all.slice(0, cap).map((x) => `  ${x.name} = ${previewValue(x.value)}`);
    if (all.length > cap) vars.push(`  ... ${all.length - cap} more`);
    if (vars.length) lines.push(`${scopeTitle(scope)} of frame #0:`, ...vars);
  }
  return lines.join("\n");
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

interface Trace {
  client: CdpClient;
  startedAt: number;
}

export function createDebugTools(state: DebugState, deps: PageToolDeps, opts: DebugToolOptions = {}): AnyTool[] {
  const pauseWaitMs = opts.pauseWaitMs ?? 3000;
  const settleMaxMs = opts.settleMaxMs ?? 3000;
  const resumeGraceMs = opts.resumeGraceMs ?? 300;
  const stepGraceMs = opts.stepGraceMs ?? 1000;
  const traceTimeoutMs = opts.traceTimeoutMs ?? 60_000;
  const traces = new Map<string, Trace>();

  /** The tab without the paused/dialog guard: debugger tools must work while the page is paused. */
  async function resolve(ctx: ToolCtx, tab: string | undefined, kind: "read" | "act"): Promise<TabRecord> {
    const service = getBrowserService();
    await service.ready();
    return service.resolveTab(ctx.caller.launchId, tab, kind);
  }

  async function debugTab(ctx: ToolCtx, tab: string | undefined, kind: "read" | "act") {
    const rec = await resolve(ctx, tab, kind);
    const session = getBrowserService().session(rec.id);
    await state.enable(rec.id, session);
    return { rec, session };
  }

  async function applyExceptionMode(session: CdpSession, mode: (typeof EXCEPTION_MODES)[number] | undefined): Promise<string | undefined> {
    if (!mode) return undefined;
    await session.send("Debugger.setPauseOnExceptions", { state: mode });
    return `Pause on exceptions: ${mode}.`;
  }

  async function waitPause(tab: string, ms: number): Promise<PausedState | undefined> {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const now = state.pausedState(tab);
      if (now) return now;
      await sleep(25);
    }
    return state.pausedState(tab);
  }

  /** Waits for the next real state: a new pause, or a resume not followed by a pause within graceMs; bounded by maxMs. */
  async function waitSettled(tab: string, before: PausedState, graceMs: number, maxMs: number): Promise<PausedState | undefined> {
    const start = Date.now();
    let resumedAt: number | undefined;
    while (Date.now() - start < maxMs) {
      const now = state.pausedState(tab);
      if (now && now !== before) return now;
      if (!now) {
        resumedAt ??= Date.now();
        if (Date.now() - resumedAt >= graceMs) return undefined;
      } else resumedAt = undefined;
      await sleep(25);
    }
    return state.pausedState(tab);
  }

  const breakpointSet = tool<ToolCtx, any>({
    name: "browser_breakpoint_set",
    title: "Browser breakpoint set",
    description:
      "Set a breakpoint by script URL and 1-based line. With logMessage it is a logpoint: the message (a console.log argument list, e.g. `\"x =\", x`) is logged and the page never pauses.",
    input: z.object({
      url: z.string().describe("URL of the script; a part of it is enough when exactly one script from browser_scripts contains it."),
      line: z.number().int().describe("1-based line."),
      column: z.number().int().optional().describe("1-based column."),
      condition: z.string().optional().describe("JavaScript condition; pauses only when true."),
      logMessage: z.string().optional(),
      tab: tabArg,
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      if (a.line < 1) throw browserError("invalid_args", "line is 1-based");
      const { rec, session } = await debugTab(ctx, a.tab, "act");
      const resolved = resolveScriptUrl(state.scripts(rec.id), a.url);
      if ("error" in resolved) throw browserError("ambiguous", resolved.error);
      const url = resolved.url;
      const column = a.column && a.column > 0 ? a.column : undefined;
      const condition = breakpointCondition(a.condition, a.logMessage);
      const r = await session.send("Debugger.setBreakpointByUrl", {
        url,
        lineNumber: a.line - 1,
        ...(column ? { columnNumber: column - 1 } : {}),
        ...(condition ? { condition } : {}),
      });
      const id = String(r.breakpointId);
      state.breakpoints.set(id, {
        id,
        tab: rec.id,
        url,
        line: a.line,
        ...(column ? { column } : {}),
        ...(a.condition ? { condition: a.condition } : {}),
        ...(a.logMessage ? { logMessage: a.logMessage } : {}),
      });
      const bound = (r.locations as unknown[] | undefined)?.length ? "bound" : "not bound yet (it binds when a script with this URL loads)";
      return `Breakpoint ${id} set at ${url}:${a.line}, ${bound}`;
    },
  });

  const breakpointRemove = tool<ToolCtx, any>({
    name: "browser_breakpoint_remove",
    title: "Browser breakpoint remove",
    description: "Remove a breakpoint by the id browser_breakpoint_set returned.",
    input: z.object({ id: z.string() }),
    annotations: { readOnlyHint: false },
    async handler(_ctx, a) {
      const info = state.breakpoints.get(a.id);
      if (!info) throw browserError("not_found", `Unknown breakpoint: ${a.id}`);
      const service = getBrowserService();
      await service.ready();
      await service.session(info.tab).send("Debugger.removeBreakpoint", { breakpointId: info.id });
      state.breakpoints.delete(info.id);
      return `Removed breakpoint ${info.id}`;
    },
  });

  const breakpointList = tool<ToolCtx, any>({
    name: "browser_breakpoint_list",
    title: "Browser breakpoint list",
    description: "List the breakpoints and logpoints set through these tools.",
    input: z.object({}),
    annotations: { readOnlyHint: true },
    handler() {
      const list = [...state.breakpoints.values()];
      if (!list.length) return "No breakpoints.";
      return list
        .map((b) => `${b.id}  ${b.url}:${b.line}${b.column ? `:${b.column}` : ""}  tab ${b.tab}${b.logMessage ? `  logpoint: ${b.logMessage}` : ""}${b.condition ? `  if ${b.condition}` : ""}`)
        .join("\n");
    },
  });

  const debuggerState = tool<ToolCtx, any>({
    name: "browser_debugger_state",
    title: "Browser debugger state",
    description:
      "Whether the page is paused at a breakpoint: the reason, the top 10 call frames, `this` and the local, closure and global variables of the top frame (capped). Optionally sets pauseOnExceptions.",
    input: z.object({ pauseOnExceptions: exceptionsArg, tab: tabArg }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { rec, session } = await debugTab(ctx, a.tab, "read");
      const note = await applyExceptionMode(session, a.pauseOnExceptions);
      const p = state.pausedState(rec.id);
      return [note, p ? await describePaused(session, p) : "Not paused."].filter(Boolean).join("\n");
    },
  });

  const debuggerPause = tool<ToolCtx, any>({
    name: "browser_debugger_pause",
    title: "Browser debugger pause",
    description: "Pause the running page at the next statement (Debugger.pause) and return the pause. With pauseOnExceptions it also sets that mode; pause=false only sets the mode.",
    input: z.object({ pauseOnExceptions: exceptionsArg, pause: z.boolean().optional().describe("Default true."), tab: tabArg }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { rec, session } = await debugTab(ctx, a.tab, "act");
      const note = await applyExceptionMode(session, a.pauseOnExceptions);
      if (a.pause === false) return note ?? "Nothing to do.";
      const before = state.pausedState(rec.id);
      if (before) return [note, "Already paused.", await describePaused(session, before)].filter(Boolean).join("\n");
      await session.send("Debugger.pause");
      const now = await waitPause(rec.id, pauseWaitMs);
      const out = now ? await describePaused(session, now) : "Pause requested; the page has not stopped yet (no JavaScript running). It pauses when the next script runs.";
      return [note, out].filter(Boolean).join("\n");
    },
  });

  const scripts = tool<ToolCtx, any>({
    name: "browser_scripts",
    title: "Browser scripts",
    description: "List the scripts the page parsed (url, scriptId, sourceMapURL), optionally filtered by text. With source=<scriptId> returns that script's source (capped).",
    input: z.object({
      text: z.string().optional().describe("Keep scripts whose URL or source map URL contains this."),
      source: z.string().optional().describe("scriptId whose source to return."),
      tab: tabArg,
    }),
    annotations: { readOnlyHint: true },
    async handler(ctx, a) {
      const { rec, session } = await debugTab(ctx, a.tab, "read");
      if (a.source) {
        const r = await withTimeout(Promise.resolve(session.send("Debugger.getScriptSource", { scriptId: a.source })), EVAL_TIMEOUT_MS, "Reading the script source timed out");
        const src = String(r?.scriptSource ?? "");
        return src.length > MAX_SOURCE_CHARS ? `${src.slice(0, MAX_SOURCE_CHARS)}\n... truncated, ${src.length - MAX_SOURCE_CHARS} more characters` : src;
      }
      const list = filterScripts(state.scripts(rec.id).filter((s) => s.url), a.text);
      if (!list.length) return "No scripts.";
      const rows = list.slice(0, MAX_SCRIPT_ROWS).map((s) => `${s.scriptId}  ${s.url}${s.sourceMapURL ? `  map: ${s.sourceMapURL}` : ""}`);
      if (list.length > MAX_SCRIPT_ROWS) rows.push(`... ${list.length - MAX_SCRIPT_ROWS} more; filter with text`);
      return rows.join("\n");
    },
  });

  const debuggerEval = tool<ToolCtx, any>({
    name: "browser_debugger_eval",
    title: "Browser debugger eval",
    description: "Evaluate an expression in a call frame of the paused page (frame = index from browser_debugger_state).",
    input: z.object({ frame: z.number().int().describe("Call frame index, 0 is the top."), expression: z.string(), tab: tabArg }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { rec, session } = await debugTab(ctx, a.tab, "act");
      const p = state.pausedState(rec.id);
      if (!p) throw browserError("invalid_args", "The page is not paused.");
      const frame = p.callFrames[a.frame];
      if (!frame) throw browserError("not_found", `No call frame ${a.frame}; there are ${p.callFrames.length}`);
      const r = await withTimeout(
        Promise.resolve(session.send("Debugger.evaluateOnCallFrame", { callFrameId: frame.callFrameId, expression: a.expression, generatePreview: true, returnByValue: false })),
        EVAL_TIMEOUT_MS,
        "The evaluation timed out",
      );
      const out = describeEval(r);
      if (!out.ok) throw browserError("invalid_args", out.text);
      return out.text;
    },
  });

  const debuggerStep = tool<ToolCtx, any>({
    name: "browser_debugger_step",
    title: "Browser debugger step",
    description: "Resume the paused page or step over, into or out of the current call. Returns the new pause, if any.",
    input: z.object({ action: z.enum(["resume", "over", "into", "out"]), tab: tabArg }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { rec, session } = await debugTab(ctx, a.tab, "act");
      const before = state.pausedState(rec.id);
      if (!before) return "The page is not paused.";
      await session.send(STEPS[a.action as keyof typeof STEPS]);
      const now = await waitSettled(rec.id, before, a.action === "resume" ? resumeGraceMs : stepGraceMs, settleMaxMs);
      if (now && now !== before) return describePaused(session, now);
      return now ? "No state change within 3 s; the page is still paused at the same place." : "Resumed; the page is running.";
    },
  });

  const traceStart = tool<ToolCtx, any>({
    name: "browser_trace_start",
    title: "Browser trace start",
    description: "Start a performance trace of the whole browser, tracked per tab. Stop it with browser_trace_stop (same tab).",
    input: z.object({ categories: z.string().optional().describe("Comma-separated trace categories; default the browser defaults."), tab: tabArg }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const rec = await resolve(ctx, a.tab, "act");
      const service = getBrowserService();
      if (traces.has(rec.id)) throw browserError("invalid_args", `A trace is already running for tab ${rec.id}; stop it with browser_trace_stop.`);
      const client = service.status().capabilities?.trace === false ? undefined : service.client();
      if (!client) throw browserError("browser_unavailable", "The browser does not expose a debugging socket");
      await client.send("Tracing.start", { transferMode: "ReturnAsStream", ...(a.categories ? { categories: a.categories } : {}) });
      traces.set(rec.id, { client, startedAt: deps.now() });
      return "Tracing started.";
    },
  });

  const traceStop = tool<ToolCtx, any>({
    name: "browser_trace_stop",
    title: "Browser trace stop",
    description:
      "Stop the trace of the tab and write it to a JSON file (loadable in the DevTools Performance panel); returns the path, duration, the 5 longest tasks over 50 ms and the LCP when present.",
    input: z.object({ tab: tabArg }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const rec = await resolve(ctx, a.tab, "act");
      const t = traces.get(rec.id);
      if (!t) throw browserError("invalid_args", `No trace is running for tab ${rec.id}; start one with browser_trace_start.`);
      traces.delete(rec.id);
      const durationMs = deps.now() - t.startedAt;
      const complete = new Promise<{ stream?: string }>((resolveDone) => {
        const off = t.client.on("Tracing.tracingComplete", (p: any) => {
          off();
          resolveDone(p ?? {});
        });
      });
      await t.client.send("Tracing.end");
      const { stream } = await withTimeout(complete, traceTimeoutMs, "The trace did not complete");
      if (!stream) throw browserError("browser_unavailable", "The browser returned no trace data");
      const dir = join(getBrowserService().home(), "traces");
      await mkdir(dir, { recursive: true });
      const file = join(dir, `${stamp()}.json`);
      await writeFile(file, "");
      for (;;) {
        const chunk = await t.client.send("IO.read", { handle: stream, size: MB });
        const data = chunk.base64Encoded ? Buffer.from(String(chunk.data), "base64") : String(chunk.data ?? "");
        await appendFile(file, data);
        if (chunk.eof) break;
      }
      await t.client.send("IO.close", { handle: stream }).catch(() => undefined);
      const size = (await stat(file)).size;
      let summary: string;
      if (size <= MAX_SUMMARY_BYTES) {
        try {
          const json = JSON.parse(await readFile(file, "utf8")) as { traceEvents?: TraceEvent[] } | TraceEvent[];
          summary = `\n${formatTraceSummary(summarizeTrace(Array.isArray(json) ? json : (json.traceEvents ?? [])))}`;
        } catch {
          summary = "\n(The trace could not be summarised.)";
        }
      } else summary = "\n(Trace too large to summarise.)";
      return `Trace written to ${file} (${Math.round(size / 1024)} KB, ${(durationMs / 1000).toFixed(1)} s)${summary}`;
    },
  });

  return [breakpointSet, breakpointRemove, breakpointList, debuggerState, debuggerPause, debuggerStep, debuggerEval, scripts, traceStart, traceStop];
}
