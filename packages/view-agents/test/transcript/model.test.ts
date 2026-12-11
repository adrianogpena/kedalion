import { describe, expect, test } from "bun:test";
import type { TraceStep } from "@kedalion/contract/agents";
import { buildTurns, countsText, metaText, toolView, turnIndexOf, turnMeta } from "../../src/transcript/model";

const user = (text: string, extra: Partial<TraceStep> = {}): TraceStep => ({ kind: "user", label: text, detail: text, ...extra });
const say = (text: string, extra: Partial<TraceStep> = {}): TraceStep => ({ kind: "assistant", label: text, detail: text, ...extra });
const tool = (name: string, arg: string, result?: string, extra: Partial<TraceStep> = {}): TraceStep => ({
  kind: "tool",
  tool: name,
  label: `${name}(${arg})`,
  detail: `${name}\n{\n  "x": "${arg}"\n}${result === undefined ? "" : `\n\nResult: ${result}`}`,
  ...(result === undefined ? { pending: true } : {}),
  ...extra,
});

describe("buildTurns", () => {
  test("a user step opens a turn; the last text after the last call is the final reply", () => {
    const turns = buildTurns([user("a", { ts: 1 }), say("first"), tool("Read", "f", "ok"), say("done"), user("b", { ts: 9 }), say("two")]);
    expect(turns.length).toBe(2);
    expect(turns[0]!.prompt!.label).toBe("a");
    expect(turns[0]!.final!.label).toBe("done");
    expect(turns[0]!.inter.map((s) => s.label)).toEqual(["first"]);
    expect(turns[0]!.calls.length).toBe(1);
    expect(turns[1]!.final!.label).toBe("two");
  });

  test("text before a trailing tool call is not a final reply", () => {
    const [t] = buildTurns([user("a"), say("working"), tool("Bash", "ls")]);
    expect(t!.final).toBeUndefined();
    expect(t!.inter.length).toBe(1);
  });

  test("interrupt and denied markers and injected sources stay inside the turn; skill opens one", () => {
    const turns = buildTurns([
      user("a"),
      tool("Bash", "rm", "no", { error: true }),
      user("The user denied this tool call.", { marker: "denied" }),
      user("[Request interrupted]", { marker: "interrupt" }),
      user("task done", { source: "task" }),
      user("/commit", { source: "skill" }),
    ]);
    expect(turns.length).toBe(2);
    expect(turns[0]!.steps.length).toBe(4);
    expect(turns[1]!.prompt!.source).toBe("skill");
  });

  test("sidechain steps are dropped and steps before any prompt form a promptless turn", () => {
    const turns = buildTurns([say("orphan"), say("side", { sidechain: true }), user("a")]);
    expect(turns.length).toBe(2);
    expect(turns[0]!.prompt).toBeUndefined();
    expect(turns[0]!.final!.label).toBe("orphan");
  });

  test("an error assistant step becomes the turn error and is not the final reply", () => {
    const [t] = buildTurns([user("a"), say("API Error: 529", { error: true })]);
    expect(t!.error).toBe("API Error: 529");
    expect(t!.final).toBeUndefined();
  });

  test("keys are unique for repeated prompts and the signature changes when a tool result arrives", () => {
    const a = buildTurns([user("x"), user("x")]);
    expect(new Set(a.map((t) => t.key)).size).toBe(2);
    const pending = buildTurns([user("a"), tool("Read", "f")])[0]!;
    const done = buildTurns([user("a"), tool("Read", "f", "ok")])[0]!;
    expect(pending.key).toBe(done.key);
    expect(pending.sig).not.toBe(done.sig);
  });
});

describe("toolView", () => {
  test("splits input and result from the detail and reads the badges", () => {
    const v = toolView(tool("Bash", "bun test", "fail\nmore", { error: true, exitCode: 1, server: "srv", shotKb: 84, durationMs: 1200 }));
    expect(v.name).toBe("Bash");
    expect(v.label).toBe("bun test");
    expect(v.status).toBe("error");
    expect(v.input).toContain('"x"');
    expect(v.output).toBe("fail\nmore");
    expect(v.result).toBe("fail");
    expect(v.exit).toBe(1);
    expect(v.server).toBe("srv");
    expect(v.shotKb).toBe(84);
  });

  test("a pending call is running; a failed call before a denied marker is denied", () => {
    expect(toolView(tool("Read", "f")).status).toBe("running");
    const denied = toolView(tool("Bash", "rm", "no", { error: true }), user("x", { marker: "denied" }));
    expect(denied.denied).toBe(true);
  });

  test("counts name tools in order and subagents as Agent", () => {
    const calls = [tool("Read", "a", "x"), tool("Grep", "b", "x"), tool("Read", "c", "x"), tool("Task", "d", "x", { subagent: { type: "t" } })];
    expect(countsText(calls)).toBe("Read ×2, Grep ×1, Agent ×1");
  });
});

describe("turn meta", () => {
  test("sums tokens and cost, derives cache percent and seconds", () => {
    const turn = buildTurns([
      user("a", { ts: 1000 }),
      say("r", {
        ts: 39000,
        model: "m",
        tokens: { input: 100, output: 50, cacheRead: 900, cacheWrite: 0 },
        cost: { input: 0.1, output: 0.1, cacheRead: 0.01, cacheWrite: 0 },
      }),
    ])[0]!;
    const m = turnMeta(turn)!;
    expect(m.seconds).toBe(38);
    expect(m.cachePct).toBe(90);
    expect(metaText(m)).toBe("Turn done · 38 s · m · 100 in · 50 out · cache 90% · $0.21");
  });

  test("turnIndexOf finds a turn by tool use id or timestamp", () => {
    const turns = buildTurns([user("a", { ts: 1 }), tool("Read", "f", "x", { toolUseId: "t1" }), user("b", { ts: 5 })]);
    expect(turnIndexOf(turns, { toolUseId: "t1" })).toBe(0);
    expect(turnIndexOf(turns, { ts: 5 })).toBe(1);
    expect(turnIndexOf(turns, { ts: 99 })).toBe(-1);
  });
});
