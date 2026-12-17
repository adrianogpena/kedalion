import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeClient, type LaunchedBrowser } from "@kedalion/cdp";
import { createTestModuleContext } from "@kedalion/core/testing";
import type { ToolCtx } from "@kedalion/mcp/context";
import { instructionsFor } from "@kedalion/mcp/status";
import { getBrowserService } from "../../src/holder";
import { browserModule, browserSockets } from "../../src/module";
import { bindBrowserRuntime, browserDebugState, setBrowserRuntimeOptions, setBrowserServiceHooks } from "../../src/ext/g17";
import { browserMigrations } from "../../src/ext/g1";
import { BROWSER_SOCKET_PATHS } from "../../src/ext/g15";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  setBrowserServiceHooks({});
  setBrowserRuntimeOptions({});
  bindBrowserRuntime(undefined);
});

const READ_ONLY = [
  "browser_image",
  "browser_console",
  "browser_network",
  "browser_cookies",
  "browser_storage",
  "browser_breakpoint_list",
  "browser_scripts",
  "browser_steps_diff",
  "zephyr_cycle",
];
const GUARDED = [
  "browser_click",
  "browser_type",
  "browser_fill",
  "browser_select",
  "browser_expand",
  "browser_open",
  "browser_navigate",
  "browser_eval",
  "browser_crawl",
  "browser_download",
  "browser_intercept",
];

const ctxOf = (launchId: string | null): ToolCtx =>
  ({ caller: { launchId, projectId: null }, mctx: {}, callId: "c1", signal: new AbortController().signal, log: {} }) as unknown as ToolCtx;

function fakeLaunch() {
  let nextTarget = 1;
  let stopped = 0;
  return {
    stopped: () => stopped,
    hooks: {
      executable: () => "fake-exe",
      lock: { pid: 1, now: () => Date.now(), processAlive: () => false, processStartTime: () => 1 },
      findStale: () => [],
      copyDelayMs: 5,
      launch: async () => {
        const client = createFakeClient({
          "Target.attachToTarget": (p: { targetId: string }) => ({ sessionId: `s-${p.targetId}` }),
          "Target.createTarget": () => ({ targetId: `x${nextTarget++}` }),
          "Page.getNavigationHistory": () => ({ currentIndex: 0, entries: [{ id: 1 }] }),
        });
        const browser = {
          channel: "pipe",
          capabilities: { channel: "pipe", devtoolsFrontend: true, trace: true },
          exited: new Promise<void>(() => {}),
          stop: async () => void stopped++,
          client,
        } as unknown as LaunchedBrowser & { client: unknown };
        return browser;
      },
      connect: (b: LaunchedBrowser) => (b as unknown as { client: never }).client,
    },
  };
}

function started(extraHome = true) {
  const home = extraHome ? mkdtempSync(join(tmpdir(), "kd-g17-")) : ".";
  if (extraHome) dirs.push(home);
  const mctx = createTestModuleContext({ home, modules: [browserModule] });
  for (const m of browserMigrations()) m.up(mctx.db);
  mctx.db.exec("create table if not exists runtime_state(key text primary key, value text, updated_at integer)");
  return mctx;
}

describe("tool set", () => {
  test("51 unique names, 9 read-only, guard flags on the acting tools", () => {
    const names = browserModule.tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBe(51);
    expect(browserModule.tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name).sort()).toEqual([...READ_ONLY].sort());
    expect(browserModule.tools.filter((t) => t.quitGuard).map((t) => t.name).sort()).toEqual([...GUARDED].sort());
    for (const n of ["browser_close", "browser_notes", "browser_target", "browser_extractor", "browser_steps", "jira_attachments"]) {
      expect(names).toContain(n);
    }
  });

  test("the instructions mention only registered tools", async () => {
    const mctx = started();
    await browserModule.start!(mctx);
    const text = instructionsFor("kedalion-browser", null);
    expect(text.length).toBeGreaterThan(100);
    const names = new Set(browserModule.tools.map((t) => t.name));
    for (const m of text.matchAll(/\b(browser_[a-z_]+|jira_attachments|zephyr_cycle)(?![a-z_*])/g)) expect(names.has(m[1]!)).toBe(true);
    await browserModule.onQuit!();
  });

  test("the module declares the browser and integrations settings and the migration", () => {
    expect(Object.keys(browserModule.settings).sort()).toEqual(["browser", "integrations"]);
    expect(browserModule.migrations.length).toBe(1);
    expect(browserModule.routes.length).toBeGreaterThan(30);
  });
});

describe("module run", () => {
  test("starts, resolves a tab for a tool call, records the step, ends the launch, quits clean", async () => {
    const fl = fakeLaunch();
    setBrowserServiceHooks(fl.hooks);
    const base = started();
    const listeners: Array<(data: unknown) => void> = [];
    const mctx = { ...base, topics: { ...base.topics, on: (_n: string, cb: (data: unknown) => void) => (listeners.push(cb), () => {}) } } as typeof base;
    expect(browserSockets()).toBeUndefined();
    await browserModule.start!(mctx);
    expect(browserSockets()?.devtoolsPrefix).toBe("/api/browser/devtools/");
    expect(Object.keys(browserSockets()!.upgrades()).length).toBe(2);
    expect(getBrowserService().status().state).toBe("stopped");

    const svc = getBrowserService();
    const opened = await svc.openTab("L1", "https://a.test/");
    expect(opened.tab.id).toMatch(/^tab_[a-z0-9]{8}$/);

    const tool = (n: string) => browserModule.tools.find((t) => t.name === n)!;
    const list = (await tool("browser_tabs").handler(ctxOf("L1"), tool("browser_tabs").input.parse({}))) as string;
    expect(list).toContain(opened.tab.id);
    expect(list).toContain("https://a.test/");

    const steps = mctx.db.all<{ tool: string; caller: string }>("select tool, caller from browser_step");
    expect(steps).toEqual([{ tool: "browser_tabs", caller: "L1" }]);

    expect(listeners.length).toBe(1);
    for (const l of listeners) l({ launchId: "L1", reason: "exit" });
    expect(mctx.db.all("select 1 from browser_step where caller = 'L1'")).toEqual([]);

    await browserModule.onQuit!();
    expect(fl.stopped()).toBe(1);
    expect(() => getBrowserService()).toThrow("not running");
    expect(mctx.db.all("select 1 from browser_step")).toEqual([]);
  });

  test("a debugger pause and resume reach the service as paused events", async () => {
    const mctx = started();
    await browserModule.start!(mctx);
    const events: unknown[] = [];
    getBrowserService().onEvent((e) => events.push(e));
    const handlers = new Map<string, (p: unknown) => void>();
    const session = { send: async () => ({}), on: (ev: string, cb: (p: unknown) => void) => (handlers.set(ev, cb), () => {}) };
    await browserDebugState.attach("t7", session as never);
    handlers.get("Debugger.paused")!({ reason: "breakpoint", callFrames: [] });
    handlers.get("Debugger.resumed")!({});
    expect(events).toEqual([
      { type: "paused", tab: "t7", paused: true, reason: "breakpoint" },
      { type: "paused", tab: "t7", paused: false },
    ]);
    browserDebugState.drop("t7");
    await browserModule.onQuit!();
  });

  test("onQuit deletes every step row", async () => {
    const mctx = started();
    await browserModule.start!(mctx);
    mctx.db.run("insert into browser_step (tool_call_id, caller, tool, args, result, at) values ('c', 'anonymous', 'browser_tabs', '', '{}', 1)");
    await browserModule.onQuit!();
    expect(mctx.db.all("select 1 from browser_step")).toEqual([]);
  });

  test("restore keeps anonymous and running callers, drops ended ones", async () => {
    const mctx = started();
    mctx.db.exec("create table launch (id text primary key, ended_at integer)");
    mctx.db.run("insert into launch values ('LIVE', null), ('OLD', 5)");
    const ins = (caller: string) =>
      mctx.db.run("insert into browser_step (tool_call_id, caller, tool, args, result, at) values ('c', ?, 'browser_tabs', '', '{}', 1)", [caller]);
    ins("LIVE");
    ins("OLD");
    ins("anonymous");
    await browserModule.start!(mctx);
    await browserModule.restore!({});
    expect(mctx.db.all<{ caller: string }>("select caller from browser_step order by caller").map((r) => r.caller)).toEqual(["LIVE", "anonymous"]);
    await browserModule.onQuit!();
  });

  test("socket tickets need the issuer; with it the stream ticket is issued", async () => {
    const mctx = started();
    await browserModule.start!(mctx);
    setBrowserRuntimeOptions({ tickets: { issue: () => "tk1" } });
    const route = browserModule.routes.find((r) => r.def.id === "browser.stream.ticket")!;
    const out = (await route.handler({}, { signal: new AbortController().signal, req: new Request("http://x") })) as { ticket: string };
    expect(out.ticket).toBe("tk1");
    expect(Object.keys(BROWSER_SOCKET_PATHS)).toContain("stream");
    await browserModule.onQuit!();
  });
});
