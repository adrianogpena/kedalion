import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import type { AnyTool, Db } from "@kedalion/core";
import { tool } from "@kedalion/contract";
import { z } from "zod";
import { browserMigrations } from "../../src/ext/g1";
import { setBrowserService } from "../../src/holder";
import { createStepLog, createStepsTools, wrapWithSteps, type StepLog } from "../../src/ext/g10";
import { toolError } from "@kedalion/mcp/registry";
import type { BrowserService } from "../../src/types";

let db: Db;
let log: StepLog;
let clock = 1000;
const now = () => (clock += 5);
const downloads = mkdtempSync(join(tmpdir(), "kd-steps-"));

const net: any[] = [];
const cons: any[] = [];
function installService() {
  const svc = {
    list: () => [{ id: "t1", owner: "L1" }],
    active: () => "t1",
    events: () => ({
      network: { entries: () => net, recorded: () => undefined },
      console: { entries: () => cons },
      bytes: () => 0,
    }),
    downloadsDir: () => downloads,
  };
  setBrowserService(svc as unknown as BrowserService);
}

const ctx = (launchId: string | null, callId = "c1") =>
  ({ caller: { launchId, projectId: null }, callId, mctx: {}, signal: new AbortController().signal, log: { warn() {} } }) as any;

function mk(name: string, handler: (a: any) => unknown): AnyTool {
  return tool({
    name,
    title: name,
    description: name,
    input: z.object({ tab: z.string().optional(), text: z.string().optional(), eval: z.string().optional() }),
    annotations: { readOnlyHint: false },
    handler: (_c: any, a: any) => handler(a),
    quitGuard: () => "busy",
  }) as unknown as AnyTool;
}

const rowsOf = (caller: string) => log.list(caller).map((r) => ({ ...r, res: JSON.parse(r.result) }));

beforeEach(() => {
  db = openDb(":memory:");
  browserMigrations()[0]!.up(db);
  log = createStepLog(db);
  net.length = 0;
  cons.length = 0;
  installService();
});

describe("wrapWithSteps", () => {
  test("keeps name, input, annotations and quitGuard", () => {
    const t = mk("browser_click", () => "ok");
    const [w] = wrapWithSteps([t], log, now);
    expect(w!.name).toBe("browser_click");
    expect(w!.input).toBe(t.input);
    expect(w!.annotations).toEqual(t.annotations);
    expect(w!.quitGuard).toBe(t.quitGuard);
  });

  test("records a row per call with callId, args without tab and numbered steps", async () => {
    const [w] = wrapWithSteps([mk("browser_click", () => "Clicked")], log, now);
    await w!.handler(ctx("L1", "call-1"), { tab: "t1", text: "Save" });
    await w!.handler(ctx("L1", "call-2"), {});
    const rows = rowsOf("L1");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.tool).toBe("browser_click");
    expect(rows[0]!.args).toBe('{"text":"Save"}');
    expect(rows[0]!.res).toMatchObject({ n: 1, ok: true, text: "Clicked", requests: [], consoleErrors: 0 });
    expect(rows[1]!.res.n).toBe(2);
    expect(db.all<{ tool_call_id: string }>("select tool_call_id from browser_step order by id").map((r) => r.tool_call_id)).toEqual(["call-1", "call-2"]);
  });

  test("anonymous calls are not recorded", async () => {
    const [w] = wrapWithSteps([mk("browser_click", () => "ok")], log, now);
    expect(await w!.handler(ctx(null), { tab: "t1" })).toBe("ok");
    expect(db.get<{ n: number }>("select count(*) as n from browser_step")!.n).toBe(0);
  });

  test("a throwing handler is recorded as an error and rethrown; toolError counts as error", async () => {
    const [bad, soft] = wrapWithSteps(
      [
        mk("browser_click", () => {
          throw new Error("not_found: nothing");
        }),
        mk("browser_wait_for", () => toolError("Boom happened")),
      ],
      log,
      now,
    );
    await expect(bad!.handler(ctx("L1"), {})).rejects.toThrow("nothing");
    await soft!.handler(ctx("L1"), {});
    const rows = rowsOf("L1");
    expect(rows[0]!.res).toMatchObject({ ok: false, text: "not_found: nothing" });
    expect(rows[1]!.res).toMatchObject({ ok: false, text: "Boom happened" });
  });

  test("records requests started and console errors during the call", async () => {
    const [w] = wrapWithSteps(
      [
        mk("browser_click", () => {
          net.push({ id: 1, method: "POST", url: "https://x.test/api/save?a=1", status: 200, done: true });
          cons.push({ id: 1, level: "error", text: "bad" }, { id: 2, level: "log", text: "fine" });
          return "ok";
        }),
      ],
      log,
      now,
    );
    await w!.handler(ctx("L1"), {});
    expect(rowsOf("L1")[0]!.res).toMatchObject({ requests: ["POST 200 /api/save?a=1"], consoleErrors: 1 });
  });

  test("value tools store [N chars] for arguments and result", async () => {
    const [w, e] = wrapWithSteps([mk("browser_fill", () => "Filled secret-value"), mk("browser_wait_for", () => "Waited")], log, now);
    await w!.handler(ctx("L1"), { text: "hunter2hunter2" });
    await e!.handler(ctx("L1"), { eval: "document.cookie" });
    const rows = rowsOf("L1");
    expect(rows[0]!.args).toBe('{"text":"[14 chars]"}');
    expect(rows[0]!.res.text).toBe("[19 chars]");
    expect(rows[1]!.args).toBe('{"eval":"[15 chars]"}');
    expect(rows[1]!.res.text).toBe("Waited");
  });

  test("args and result are cut to 120 characters on one line", async () => {
    const [w] = wrapWithSteps([mk("browser_click", () => `line one\n${"y".repeat(300)}`)], log, now);
    await w!.handler(ctx("L1"), { text: "x".repeat(300) });
    const r = rowsOf("L1")[0]!;
    expect(r.args.length).toBeLessThanOrEqual(120);
    expect(r.res.text.length).toBeLessThanOrEqual(120);
    expect(r.res.text.startsWith("line one yyy")).toBe(true);
  });
});

describe("step log", () => {
  const rec = (caller: string, tool = "t") => log.record({ toolCallId: "c", caller, tool, args: "", result: JSON.stringify({ ok: true, ms: 1, text: "", requests: [], consoleErrors: 0 }), at: 1 });

  test("caps 500 rows per caller, oldest first out", () => {
    for (let i = 0; i < 503; i++) rec("L1", `t${i}`);
    const rows = log.list("L1");
    expect(rows).toHaveLength(500);
    expect(rows[0]!.tool).toBe("t3");
    expect(log.list("L1", { limit: 2 }).map((r) => r.tool)).toEqual(["t501", "t502"]);
  });

  test("the counter is rebuilt from the highest stored n", () => {
    rec("L1");
    rec("L1");
    const again = createStepLog(db);
    again.record({ toolCallId: "c", caller: "L1", tool: "t", args: "", result: "{}", at: 1 });
    expect(JSON.parse(again.list("L1").at(-1)!.result).n).toBe(3);
  });

  test("prune keeps matching callers; without a predicate it deletes everything", () => {
    rec("L1");
    rec("L2");
    rec("anonymous");
    expect(log.prune((c) => c === "L1")).toBe(2);
    expect(log.list("L1")).toHaveLength(1);
    expect(log.prune()).toBe(1);
    expect(log.list("L1")).toHaveLength(0);
  });
});

describe("steps tools", () => {
  const deps = { titleOf: () => undefined, isLaunchLive: () => true, knowledgeHint: () => "", now: () => 1_700_000_000_000 };
  const get = (name: string) => createStepsTools(log, deps).find((t) => t.name === name)!;
  const call = (name: string, args: any, caller: string | null = "L1") => get(name).handler(ctx(caller), args) as any;

  async function seed(...names: string[]) {
    const [w] = wrapWithSteps([mk("browser_click", (a) => `done ${a.text ?? ""}`)], log, now);
    for (const n of names) await w!.handler(ctx("L1"), { text: n });
  }

  test("browser_steps lists newest last, limits, and clears", async () => {
    expect((await call("browser_steps", {})).text).toBe("No steps recorded.");
    await seed("a", "b", "c");
    const all = (await call("browser_steps", {})).text.split("\n");
    expect(all).toHaveLength(3);
    expect(all[0]).toBe('#1 browser_click {"text":"a"} ok 5ms -> done a');
    expect((await call("browser_steps", { limit: 1 })).text).toBe('#3 browser_click {"text":"c"} ok 5ms -> done c');
    await call("browser_steps", { clear: true });
    expect((await call("browser_steps", {})).text).toBe("No steps recorded.");
  });

  test("mark, diff and export of runs", async () => {
    await seed("pre");
    expect(await call("browser_steps_mark", { name: "r1" })).toBe("Run r1 started.");
    await seed("a", "b");
    await call("browser_steps_mark", { name: "r2" });
    await seed("a", "c", "d");
    const diff = (await call("browser_steps_diff", { a: "r1", b: "r2" })).text;
    expect(diff).toContain('step 2: different call: a=browser_click {"text":"b"} | b=browser_click {"text":"c"}');
    expect(diff).toContain('step 3: only in b: browser_click {"text":"d"}');
    expect((await call("browser_steps_diff", { a: "r1", b: "r1" })).text).toBe("No differences in 2 steps.");
    await expect(async () => call("browser_steps_diff", { a: "r1", b: "zz" })).toThrow("No run named zz.");
    await call("browser_steps_mark", { name: "r1" });
    expect((await call("browser_steps_diff", { a: "r1", b: "r1" })).text).toBe("No differences in 0 steps.");
  });

  test("a run ends at the next later mark and re-marking moves it", async () => {
    await call("browser_steps_mark", { name: "r1" });
    await seed("a");
    await call("browser_steps_mark", { name: "r2" });
    await seed("b");
    const out = await call("browser_steps_export", { run: "r1", path: "run1.json" });
    expect(out).toContain("Saved 1 steps to");
    const saved = JSON.parse(readFileSync(join(downloads, "run1.json"), "utf8"));
    expect(saved.map((s: any) => s.args)).toEqual(['{"text":"a"}']);
  });

  test("export default name, md format, limits and refusals", async () => {
    await seed("a");
    const msg = await call("browser_steps_export", { format: "md" });
    const path = msg.replace("Saved 1 steps to ", "");
    expect(path.startsWith(downloads)).toBe(true);
    expect(path).toMatch(/kedalion-steps-.*\.md$/);
    expect(readFileSync(path, "utf8")).toContain("## 1. browser_click");
    writeFileSync(join(downloads, "taken.json"), "x");
    await expect(call("browser_steps_export", { path: "taken.json" })).rejects.toThrow("already exists");
    await expect(call("browser_steps_export", { path: "../out.json" })).rejects.toThrow("path must be inside the Downloads folder.");
    await expect(call("browser_steps_export", { path: "a.txt" })).rejects.toThrow("path must end in .json or .md.");
    await expect(call("browser_steps_export", { run: "nope" })).rejects.toThrow("No run named nope.");
    expect(existsSync(join(downloads, "a.txt"))).toBe(false);
  });

  test("diff reports result, console error and request differences", async () => {
    const mkRun = async (name: string, text: string, errs: number, req: string) => {
      await call("browser_steps_mark", { name });
      log.record({
        toolCallId: "c",
        caller: "L1",
        tool: "browser_click",
        args: "{}",
        result: JSON.stringify({ ok: true, ms: 1, text, requests: [req], consoleErrors: errs }),
        at: 1,
      });
    };
    await mkRun("x", "one", 0, "GET 200 /a");
    await mkRun("y", "two", 2, "GET 500 /a");
    const diff = (await call("browser_steps_diff", { a: "x", b: "y" })).text;
    expect(diff).toContain('result a="one" b="two"');
    expect(diff).toContain("console errors a=0 b=2");
    expect(diff).toContain("request only in a: GET 200 /a");
    expect(diff).toContain("request only in b: GET 500 /a");
  });
});
