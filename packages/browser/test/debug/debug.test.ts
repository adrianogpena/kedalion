import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeClient } from "@kedalion/cdp";
import type { ToolCtx } from "@kedalion/mcp/context";
import { createDebugState, createDebugTools } from "../../src/ext/g12";
import { setBrowserService } from "../../src/holder";
import type { BrowserService, PageToolDeps, TabRecord } from "../../src/types";

const rec: TabRecord = {
  id: "t1",
  targetId: "T1",
  url: "https://app.example.com/",
  title: "App",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  owner: "L1",
  openedBy: "mcp",
  openedAt: 0,
  lastUsedAt: 0,
  pinned: null,
};
const ctx = { caller: { launchId: "L1", projectId: null } } as unknown as ToolCtx;
const deps: PageToolDeps = { titleOf: () => undefined, isLaunchLive: () => true, knowledgeHint: () => "", now: () => Date.now() };
const fast = { pauseWaitMs: 150, settleMaxMs: 400, resumeGraceMs: 40, stepGraceMs: 80, traceTimeoutMs: 150 };

let dir: string;
let client: ReturnType<typeof createFakeClient>;
let traceCapable = true;
let breakpointCount = 0;

const frame = (i: number) => ({
  callFrameId: `cf${i}`,
  functionName: i === 0 ? "" : `fn${i}`,
  location: { scriptId: "s1", lineNumber: 9 + i, columnNumber: 2 },
  url: "https://app.example.com/app.js",
  this: { type: "object", description: "Window" },
  scopeChain:
    i === 0
      ? [
          { type: "local", object: { objectId: "o-local" } },
          { type: "global", object: { objectId: "o-global" } },
        ]
      : [],
});

function setup() {
  breakpointCount = 0;
  client = createFakeClient({
    "Debugger.setBreakpointByUrl": (p) => ({ breakpointId: `bp${++breakpointCount}:${p.lineNumber}`, locations: p.url.includes("unloaded") ? [] : [{}] }),
    "Debugger.getScriptSource": () => ({ scriptSource: "x".repeat(25_000) }),
    "Runtime.getProperties": (p) => ({
      result:
        p.objectId === "o-local"
          ? [{ name: "a", value: { type: "number", value: 1 } }]
          : Array.from({ length: 12 }, (_, i) => ({ name: `g${i}`, value: { type: "number", value: i } })),
    }),
    "Debugger.evaluateOnCallFrame": (p) => (p.expression === "boom" ? { exceptionDetails: { exception: { description: "ReferenceError: boom" } } } : { result: { type: "number", value: 42 } }),
    "Debugger.resume": () => client.emit("Debugger.resumed", {}, "S1"),
    "Debugger.stepOver": () => {
      client.emit("Debugger.resumed", {}, "S1");
      client.emit("Debugger.paused", { reason: "other", callFrames: [frame(0)], hitBreakpoints: [] }, "S1");
    },
    "Debugger.pause": () => client.emit("Debugger.paused", { reason: "other", callFrames: [frame(0), frame(1)], hitBreakpoints: [] }, "S1"),
    "Tracing.start": () => ({}),
    "Tracing.end": () => {
      queueMicrotask(() => client.emit("Tracing.tracingComplete", { stream: "str1" }));
      return {};
    },
    "IO.read": () => ({
      data: JSON.stringify({
        traceEvents: [
          { name: "navigationStart", ph: "R", ts: 1_000_000 },
          { name: "RunTask", ph: "X", ts: 1_100_000, dur: 120_000 },
          { name: "RunTask", ph: "X", ts: 1_300_000, dur: 10_000 },
          { name: "largestContentfulPaint::Candidate", ph: "R", ts: 1_500_000 },
        ],
      }),
      eof: true,
    }),
  });
  const svc = {
    ready: async () => {},
    resolveTab: () => rec,
    session: () => client.session("S1"),
    client: () => client,
    home: () => dir,
    status: () => ({ state: "running", capabilities: { channel: "pipe", devtoolsFrontend: false, trace: traceCapable } }),
  } as unknown as BrowserService;
  setBrowserService(svc);
}

function build() {
  const state = createDebugState();
  const tools = createDebugTools(state, deps, fast);
  const run = async (name: string, args: object = {}) => tools.find((t) => t.name === name)!.handler(ctx, args) as Promise<string>;
  const fail = async (name: string, args: object = {}) => {
    try {
      await run(name, args);
    } catch (e) {
      return e as { code: string; message: string };
    }
    throw new Error("expected an error");
  };
  return { state, tools, run, fail };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kd-debug-"));
  traceCapable = true;
  setup();
});
afterEach(() => {
  setBrowserService(undefined);
  rmSync(dir, { recursive: true, force: true });
});

const parse = (id: string, url: string) => client.emit("Debugger.scriptParsed", { scriptId: id, url, sourceMapURL: id === "s1" ? "app.js.map" : "" }, "S1");

describe("tool set", () => {
  test("ten tools with the frozen names and readOnlyHint", () => {
    const { tools } = build();
    expect(tools.map((t) => t.name)).toEqual([
      "browser_breakpoint_set",
      "browser_breakpoint_remove",
      "browser_breakpoint_list",
      "browser_debugger_state",
      "browser_debugger_pause",
      "browser_debugger_step",
      "browser_debugger_eval",
      "browser_scripts",
      "browser_trace_start",
      "browser_trace_stop",
    ]);
    const ro = tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name);
    expect(ro).toEqual(["browser_breakpoint_list", "browser_scripts"]);
  });
});

describe("breakpoints", () => {
  test("set, list, remove", async () => {
    const { run, fail } = build();
    await run("browser_scripts");
    parse("s1", "https://app.example.com/app.js");
    expect(await run("browser_breakpoint_set", { url: "app.js", line: 10, column: 3, condition: "a > 1" })).toBe(
      "Breakpoint bp1:9 set at https://app.example.com/app.js:10, bound",
    );
    const call = client.calls.find((c) => c.method === "Debugger.setBreakpointByUrl")!;
    expect(call.params).toEqual({ url: "https://app.example.com/app.js", lineNumber: 9, columnNumber: 2, condition: "a > 1" });
    expect(await run("browser_breakpoint_set", { url: "unloaded.js", line: 2, logMessage: '"x =", x' })).toBe(
      "Breakpoint bp2:1 set at unloaded.js:2, not bound yet (it binds when a script with this URL loads)",
    );
    expect(client.calls.at(-1)!.params.condition).toBe('(console.log("x =", x), false)');
    expect(await run("browser_breakpoint_list")).toBe(
      "bp1:9  https://app.example.com/app.js:10:3  tab t1  if a > 1\nbp2:1  unloaded.js:2  tab t1  logpoint: \"x =\", x",
    );
    expect(await run("browser_breakpoint_remove", { id: "bp1:9" })).toBe("Removed breakpoint bp1:9");
    expect(client.calls.at(-1)).toMatchObject({ method: "Debugger.removeBreakpoint", params: { breakpointId: "bp1:9" } });
    expect((await fail("browser_breakpoint_remove", { id: "nope" })).code).toBe("not_found");
    expect((await fail("browser_breakpoint_remove", { id: "nope" })).message).toBe("Unknown breakpoint: nope");
  });

  test("line is 1-based and several matching scripts are ambiguous", async () => {
    const { run, fail } = build();
    await run("browser_scripts");
    expect(await fail("browser_breakpoint_set", { url: "a.js", line: 0 })).toMatchObject({ code: "invalid_args", message: "line is 1-based" });
    parse("s2", "https://x.test/a.js");
    parse("s3", "https://y.test/a.js");
    const e = await fail("browser_breakpoint_set", { url: "a.js", line: 1 });
    expect(e.code).toBe("ambiguous");
    expect(e.message).toBe('"a.js" matches 2 scripts; use a longer part of the URL:\nhttps://x.test/a.js\nhttps://y.test/a.js');
  });

  test("an empty list says so and dropping a tab removes its breakpoints", async () => {
    const { run, state } = build();
    expect(await run("browser_breakpoint_list")).toBe("No breakpoints.");
    await run("browser_breakpoint_set", { url: "u.js", line: 1 });
    state.drop("t1");
    expect(await run("browser_breakpoint_list")).toBe("No breakpoints.");
  });
});

describe("pause, state, eval, step", () => {
  test("lazy enable, not paused text, exception mode", async () => {
    const { run } = build();
    expect(client.calls.some((c) => c.method === "Debugger.enable")).toBe(false);
    expect(await run("browser_debugger_state", { pauseOnExceptions: "all" })).toBe("Pause on exceptions: all.\nNot paused.");
    expect(client.calls.filter((c) => c.method === "Debugger.enable")).toHaveLength(1);
    await run("browser_debugger_state");
    expect(client.calls.filter((c) => c.method === "Debugger.enable")).toHaveLength(1);
    expect(await run("browser_debugger_pause", { pauseOnExceptions: "none", pause: false })).toBe("Pause on exceptions: none.");
  });

  test("pause returns the block, probe reports paused, then already paused", async () => {
    const { run, state } = build();
    const seen: string[] = [];
    state.onPausedChange((t, p, r) => seen.push(`${t}:${p}:${r ?? ""}`));
    const out = await run("browser_debugger_pause");
    expect(state.paused("t1")).toBe(true);
    expect(state.paused("t2")).toBe(false);
    expect(seen).toEqual(["t1:true:other"]);
    expect(out).toContain("Paused: other");
    expect(out).toContain("Call stack:\n#0 (anonymous)  https://app.example.com/app.js:10:3\n#1 fn1  https://app.example.com/app.js:11:3");
    expect(out).toContain("this = Window");
    expect(out).toContain("Locals of frame #0:\n  a = 1");
    expect(out).toContain("Global scope of frame #0:");
    expect(out).toContain("  g9 = 9");
    expect(out).not.toContain("g10 = ");
    expect(out).toContain("  ... 2 more");
    expect(await run("browser_debugger_pause")).toStartWith("Already paused.\nPaused: other");
    expect(await run("browser_debugger_state")).toStartWith("Paused: other");
  });

  test("pause with nothing running", async () => {
    const { run } = build();
    client.handlers["Debugger.pause"] = () => ({});
    expect(await run("browser_debugger_pause")).toBe(
      "Pause requested; the page has not stopped yet (no JavaScript running). It pauses when the next script runs.",
    );
  });

  test("eval needs a pause and a known frame, reports exceptions", async () => {
    const { run, fail } = build();
    await run("browser_debugger_state");
    expect(await fail("browser_debugger_eval", { frame: 0, expression: "1" })).toMatchObject({ code: "invalid_args", message: "The page is not paused." });
    await run("browser_debugger_pause");
    expect(await fail("browser_debugger_eval", { frame: 5, expression: "1" })).toMatchObject({ code: "not_found", message: "No call frame 5; there are 2" });
    expect(await run("browser_debugger_eval", { frame: 1, expression: "1+1" })).toBe("42");
    expect(client.calls.at(-1)!.params).toMatchObject({ callFrameId: "cf1", expression: "1+1" });
    expect((await fail("browser_debugger_eval", { frame: 0, expression: "boom" })).message).toBe("ReferenceError: boom");
  });

  test("step: not paused, resume, over with a new pause, unchanged", async () => {
    const { run } = build();
    await run("browser_debugger_state");
    expect(await run("browser_debugger_step", { action: "resume" })).toBe("The page is not paused.");
    await run("browser_debugger_pause");
    expect(await run("browser_debugger_step", { action: "over" })).toStartWith("Paused: other\nCall stack:\n#0 (anonymous)");
    expect(await run("browser_debugger_step", { action: "resume" })).toBe("Resumed; the page is running.");
    expect(client.calls.some((c) => c.method === "Debugger.resume")).toBe(true);
    await run("browser_debugger_pause");
    client.handlers["Debugger.stepInto"] = () => ({});
    expect(await run("browser_debugger_step", { action: "into" })).toBe("No state change within 3 s; the page is still paused at the same place.");
  });
});

describe("scripts", () => {
  test("rows, filter, cap and source", async () => {
    const { run } = build();
    await run("browser_scripts");
    expect(await run("browser_scripts")).toBe("No scripts.");
    parse("s1", "https://app.example.com/app.js");
    parse("s2", "https://cdn.example.com/lib.js");
    parse("s9", "");
    expect(await run("browser_scripts")).toBe("s1  https://app.example.com/app.js  map: app.js.map\ns2  https://cdn.example.com/lib.js");
    expect(await run("browser_scripts", { text: "LIB" })).toBe("s2  https://cdn.example.com/lib.js");
    for (let i = 0; i < 110; i++) parse(`n${i}`, `https://c.test/${i}.js`);
    const rows = (await run("browser_scripts", { text: "c.test" })).split("\n");
    expect(rows).toHaveLength(101);
    expect(rows.at(-1)).toBe("... 10 more; filter with text");
    const src = await run("browser_scripts", { source: "s1" });
    expect(src.endsWith("\n... truncated, 5000 more characters")).toBe(true);
    expect(src.length).toBe(20_000 + "\n... truncated, 5000 more characters".length);
  });
});

describe("trace", () => {
  test("start, duplicate, stop writes the file and summarises", async () => {
    const { run, fail } = build();
    expect(await run("browser_trace_start", { categories: "devtools.timeline" })).toBe("Tracing started.");
    expect(client.calls.find((c) => c.method === "Tracing.start")!.params).toEqual({ transferMode: "ReturnAsStream", categories: "devtools.timeline" });
    expect((await fail("browser_trace_start")).message).toBe("A trace is already running for tab t1; stop it with browser_trace_stop.");
    const out = await run("browser_trace_stop");
    const m = out.match(/^Trace written to (.+\.json) \((\d+) KB, [\d.]+ s\)\n/)!;
    expect(m).not.toBeNull();
    expect(m[1]!.startsWith(join(dir, "traces"))).toBe(true);
    expect(existsSync(m[1]!)).toBe(true);
    expect(JSON.parse(readFileSync(m[1]!, "utf8")).traceEvents).toHaveLength(4);
    expect(out).toContain("Long tasks (>50 ms), longest first:\n  120 ms at +100 ms");
    expect(out).not.toContain("10 ms at");
    expect(out).toContain("LCP: 500 ms after navigation start");
    expect(client.calls.some((c) => c.method === "IO.close")).toBe(true);
  });

  test("stop without a trace", async () => {
    const { fail } = build();
    expect(await fail("browser_trace_stop")).toMatchObject({ code: "invalid_args", message: "No trace is running for tab t1; start one with browser_trace_start." });
  });

  test("no trace capability", async () => {
    traceCapable = false;
    setup();
    const { fail } = build();
    expect(await fail("browser_trace_start")).toMatchObject({ code: "browser_unavailable", message: "The browser does not expose a debugging socket" });
  });

  test("a trace that never completes times out", async () => {
    const { run, fail } = build();
    client.handlers["Tracing.end"] = () => ({});
    await run("browser_trace_start");
    expect((await fail("browser_trace_stop")).code).toBe("timeout");
  });
});
