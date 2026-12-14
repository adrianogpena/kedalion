import { describe, expect, test } from "bun:test";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { FEED_ROWS, ROUTE_FADE_MS, ROUTE_HOLD_MS, areasOf, boardOf, feedOf, freshPulses, legsOf, mountActivity, routeOf, stationOf, type Step } from "../../src/activity";
import type { AgentsCtx } from "../../src/ctx";

useDom();

const step = (s: Omit<Step, "detail">): Step => ({ detail: "", ...s });
const prompt = (ts: number): Step => step({ kind: "user", label: "go", ts });
const tool = (area: Step["area"], ts: number, over: Partial<Step> = {}): Step => step({ kind: "tool", label: `${area} call`, tool: "T", area, ts, durationMs: 10, ...over });

describe("board model", () => {
  test("counts calls per area and resets errors on a prompt", () => {
    const b = boardOf([prompt(1), tool("shell", 2, { error: true }), tool("files", 3), prompt(4), tool("shell", 5)], 10, false);
    expect(b.stations.you!.count).toBe(2);
    expect(b.stations.shell!.count).toBe(2);
    expect(b.stations.shell!.errors).toBe(0);
    expect(b.stations.files!.count).toBe(1);
    expect(b.errors).toBe(1);
    expect(b.tools).toBe(3);
  });

  test("counts model requests once per message and tracks context and model", () => {
    const a = step({ kind: "assistant", label: "a", messageId: "m1", model: "claude-opus-4-7", contextPercent: 42 });
    const b = boardOf([a, { ...a, kind: "tool", area: "shell" }, { ...a, messageId: "m2", contextPercent: 75 }], 0, false);
    expect(b.stations.model!.count).toBe(2);
    expect(b.context).toBe(75);
    expect(b.model).toBe("claude-opus-4-7");
    expect(b.models).toEqual([{ name: "opus 4.7", n: 2 }]);
  });

  test("pending calls run only while live", () => {
    const steps = [tool("shell", 5, { pending: true }), tool("agents", 6, { pending: true, subagent: {} })];
    expect(boardOf(steps, 10, false).stations.shell!.running).toBe(0);
    const live = boardOf(steps, 10, true);
    expect(live.stations.shell!.running).toBe(1);
    expect(live.stations.shell!.since).toBe(5);
    expect(live.agents).toBe(1);
  });

  test("stationOf skips thinking and sub-prompts", () => {
    expect(stationOf(step({ kind: "thinking", label: "" }))).toBeUndefined();
    expect(stationOf(step({ kind: "user", label: "", source: "system" }))).toBeUndefined();
    expect(stationOf(tool("web", 1))).toBe("web");
  });

  test("route legs link consecutive areas and fade", () => {
    const steps = [prompt(1000), tool("shell", 2000), tool("shell", 3000), tool("files", 4000)];
    const fresh = routeOf(steps, 5000);
    expect(fresh.map((l) => `${l.from}>${l.to}`)).toEqual(["you>shell", "shell>files"]);
    expect(fresh.every((l) => l.opacity === 1)).toBe(true);
    const fading = routeOf(steps, 4000 + ROUTE_HOLD_MS + ROUTE_FADE_MS / 2);
    expect(fading).toHaveLength(2);
    expect(fading[1]!.opacity).toBeCloseTo(0.5, 1);
    expect(fading[0]!.opacity).toBeLessThan(fading[1]!.opacity);
    expect(routeOf(steps, 4000 + ROUTE_HOLD_MS + ROUTE_FADE_MS)).toHaveLength(0);
  });

  test("areas and legs for the nocturne board", () => {
    const b = boardOf([prompt(1), tool("shell", 2), tool("files", 3), tool("shell", 4)], 5, false);
    expect(areasOf(b, (id) => id).map((a) => a.id)).toEqual(["you", "shell", "files"]);
    const legs = legsOf(b.route);
    expect(legs.find((l) => l.from === "shell" && l.to === "files")!.n).toBe(1);
    expect(legs.filter((l) => l.last)).toHaveLength(1);
  });
});

describe("feed", () => {
  test("newest first, omits thinking, folds finished calls in one area", () => {
    const rows = feedOf([prompt(1), step({ kind: "thinking", label: "hm" }), tool("files", 2), tool("files", 3), tool("shell", 4, { error: true })], false);
    expect(rows.map((r) => r.area)).toEqual(["shell", "files", "you"]);
    expect(rows[0]!.status).toBe("err");
    expect(rows[1]!.more).toBe(1);
    expect(rows[1]!.ms).toBe(20);
  });

  test("is capped", () => {
    const steps = Array.from({ length: 60 }, (_, i) => tool(i % 2 ? "shell" : "files", i));
    expect(feedOf(steps, false)).toHaveLength(FEED_ROWS);
    expect(feedOf(steps, false, 5)).toHaveLength(5);
  });

  test("model change row", () => {
    const rows = feedOf([step({ kind: "assistant", label: "", modelFrom: "claude-opus-4-7", model: "claude-sonnet-5-5" })], false);
    expect(rows[0]).toMatchObject({ status: "model", label: "opus 4.7 → sonnet 5.5" });
  });
});

describe("pulses", () => {
  test("only new steps pulse, subagent steps on agents, capped at six", () => {
    const steps = [tool("shell", 1), tool("files", 2), tool("shell", 3, { sidechain: true, error: true })];
    expect(freshPulses(steps, 1)).toEqual([
      { area: "files", error: false },
      { area: "agents", error: true },
    ]);
    expect(freshPulses(steps, 3)).toEqual([]);
    expect(freshPulses(Array.from({ length: 20 }, (_, i) => tool("shell", i)), 0)).toHaveLength(6);
  });
});

describe("mount", () => {
  function setup(first: Step[]) {
    const topics = new Map<string, (d: unknown) => void>();
    const opened: unknown[] = [];
    const ctx = {
      store: { sessions: signal([{ id: "s1", status: "running" }]), status: signal({}) },
      call: async () => ({ steps: first }),
      open: (t: unknown) => void opened.push(t),
    } as unknown as AgentsCtx;
    const box = document.createElement("div");
    document.body.append(box);
    const handle = mountActivity(box, { ctx, sessionId: "s1", onTopic: (n, fn) => (topics.set(n, fn), () => topics.delete(n)) });
    return { box, handle, topics, opened };
  }

  test("renders the board and feed, then pulses on a pushed step", async () => {
    const { box, handle, topics } = setup([prompt(1), tool("shell", 2)]);
    await handle.ready;
    expect(box.querySelectorAll(".nc-activity-station")).toHaveLength(2);
    expect(box.querySelectorAll(".nc-activity-feed li")).toHaveLength(2);
    expect(box.querySelector(".nc-activity-pulse")).toBeNull();
    topics.get("agents.trace.s1")!({ steps: [prompt(1), tool("shell", 2), tool("shell", 3, { error: true })] });
    expect(box.querySelectorAll(".nc-activity-pulse")).toHaveLength(1);
    expect((box.querySelector(".nc-activity-pulse") as HTMLElement).dataset.err).toBeDefined();
    expect(box.querySelector(".nc-activity-feed li[data-new]")).not.toBeNull();
    expect(box.textContent).toContain("1 error");
    handle.destroy();
    expect(topics.size).toBe(0);
  });

  test("empty trace shows the empty state", async () => {
    const { box, handle } = setup([]);
    await handle.ready;
    expect(box.textContent).toContain("No messages or tool calls yet.");
    handle.destroy();
  });
});
