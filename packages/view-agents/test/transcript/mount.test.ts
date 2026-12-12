import { describe, expect, test } from "bun:test";
import type { TraceStep } from "@kedalion/contract/agents";
import { useDom } from "../../../ui/test/dom";
import type { AgentsCtx } from "../../src/ctx";
import { mountTranscript } from "../../src/transcript";

useDom();

const user = (text: string, ts: number): TraceStep => ({ kind: "user", label: text, detail: text, ts });
const say = (text: string): TraceStep => ({ kind: "assistant", label: text, detail: text });
const tool = (id: string, name: string, result?: string): TraceStep => ({
  kind: "tool",
  tool: name,
  label: `${name}(f)`,
  toolUseId: id,
  detail: `${name}\n{}${result === undefined ? "" : `\n\nResult: ${result}`}`,
  ...(result === undefined ? { pending: true } : {}),
});

function turnSteps(n: number): TraceStep[] {
  const out: TraceStep[] = [];
  for (let i = 1; i <= n; i++) out.push(user(`prompt ${i}`, i), tool(`t${i}`, "Read", "ok"), say(`reply ${i}`));
  return out;
}

function fake(steps: TraceStep[] | "fail") {
  const calls: { name: string; input: unknown }[] = [];
  const ctx = {
    call: async (name: string, input: unknown) => {
      calls.push({ name, input });
      if (name === "trace") {
        if (steps === "fail") throw new Error("x");
        return { steps };
      }
      return { ok: true };
    },
  } as unknown as AgentsCtx;
  const listeners = new Set<(d: unknown) => void>();
  const onTopic = (_n: string, fn: (d: unknown) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  return { ctx, calls, listeners, onTopic, emit: (d: unknown) => [...listeners].forEach((f) => f(d)) };
}

const turnsOf = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>("article.nc-turn")];

describe("mountTranscript", () => {
  test("full: prompt, expanded tool row, reply and meta; one trace call", async () => {
    const f = fake([user("hello", 1), say("thinking out loud"), tool("t1", "Read", "ok"), say("**done**")]);
    const el = document.createElement("div");
    const h = mountTranscript(el, { ctx: f.ctx, sessionId: "s", mode: "full", onTopic: f.onTopic });
    await h.ready;
    const [t] = turnsOf(el);
    expect(t!.querySelector(".nc-turn-row[data-who=user] p")!.textContent).toBe("hello");
    expect(t!.querySelector("details.ag-tool")!.hasAttribute("open")).toBe(true);
    expect(t!.querySelector(".nc-turn-row[data-who=assistant] strong")!.textContent).toBe("done");
    expect(t!.querySelectorAll(".ag-st[data-k=say]").length).toBe(1);
    expect(f.calls).toEqual([{ name: "trace", input: { sessionId: "s" } }]);
    h.destroy();
  });

  test("compact: one folded line with counts, tool rows folded, switching mode makes no new call", async () => {
    const f = fake([user("hello", 1), tool("t1", "Read", "ok"), tool("t2", "Read", "ok"), tool("t3", "Grep", "ok"), say("done")]);
    const el = document.createElement("div");
    const h = mountTranscript(el, { ctx: f.ctx, sessionId: "s", mode: "compact", onTopic: f.onTopic });
    await h.ready;
    const fold = el.querySelector("details.nc-turn-tools")!;
    expect(fold.querySelector("summary")!.textContent).toContain("3 tool calls");
    expect(fold.querySelector(".nc-turn-n")!.textContent).toBe("Read ×2, Grep ×1");
    expect(fold.hasAttribute("open")).toBe(false);
    expect(fold.querySelector("details.ag-tool")!.hasAttribute("open")).toBe(false);
    h.setMode("full");
    expect(el.querySelector("details.nc-turn-tools")).toBeNull();
    expect(el.querySelectorAll("details.ag-tool").length).toBe(3);
    expect(f.calls.length).toBe(1);
    h.destroy();
  });

  test("a turn without tool calls has no fold", async () => {
    const f = fake([user("hi", 1), say("hello")]);
    const el = document.createElement("div");
    const h = mountTranscript(el, { ctx: f.ctx, sessionId: "s", mode: "compact", onTopic: f.onTopic });
    await h.ready;
    expect(el.querySelector("details")).toBeNull();
    h.destroy();
  });

  test("shows the last 20 turns; Load earlier adds 20 without duplicates until none remain", async () => {
    const f = fake(turnSteps(45));
    const el = document.createElement("div");
    const h = mountTranscript(el, { ctx: f.ctx, sessionId: "s", mode: "compact", onTopic: f.onTopic });
    await h.ready;
    expect(turnsOf(el).length).toBe(20);
    const btn = el.querySelector<HTMLButtonElement>(".nc-transcript-bar button")!;
    expect(btn.textContent).toBe("Load earlier (25 more turns)");
    expect(turnsOf(el)[0]!.querySelector("p")!.textContent).toBe("prompt 26");
    await h.loadEarlier();
    expect(turnsOf(el).length).toBe(40);
    expect(turnsOf(el)[0]!.querySelector("p")!.textContent).toBe("prompt 6");
    btn.click();
    await h.ready;
    await Promise.resolve();
    const texts = turnsOf(el).map((t) => t.querySelector(".ag-tr-prompt p")!.textContent);
    expect(texts.length).toBe(45);
    expect(new Set(texts).size).toBe(45);
    expect(texts[0]).toBe("prompt 1");
    expect(el.querySelector<HTMLElement>(".nc-transcript-bar")!.hidden).toBe(true);
    expect(f.calls.length).toBe(1);
    h.destroy();
  });

  test("empty and failed loads show their text", async () => {
    const a = fake([]);
    const el = document.createElement("div");
    const h = mountTranscript(el, { ctx: a.ctx, sessionId: "s", mode: "full", onTopic: a.onTopic });
    await h.ready;
    expect(el.querySelector<HTMLElement>(".ag-empty")!.hidden).toBe(false);
    expect(el.querySelector(".ag-empty")!.textContent).toBe("Nothing in this transcript yet.");
    h.destroy();
    const b = fake("fail");
    const el2 = document.createElement("div");
    const h2 = mountTranscript(el2, { ctx: b.ctx, sessionId: "s", mode: "full", onTopic: b.onTopic });
    await h2.ready;
    expect(el2.querySelector(".ag-empty")!.textContent).toBe("The transcript could not be loaded.");
    h2.destroy();
  });

  test("follow: live tail frames append a turn, keep untouched turns, ignore other sessions; destroy unsubscribes", async () => {
    const f = fake([]);
    const el = document.createElement("div");
    const h = mountTranscript(el, { ctx: f.ctx, sessionId: "s", mode: "compact", follow: true, onTopic: f.onTopic });
    await h.ready;
    expect(f.calls).toEqual([{ name: "preview", input: { sessionId: "s" } }]);
    f.emit({ sessionId: "s", events: [user("one", 1), say("r1")] });
    expect(turnsOf(el).length).toBe(1);
    const first = turnsOf(el)[0]!;
    f.emit({ sessionId: "other", events: [user("zzz", 1)] });
    expect(turnsOf(el).length).toBe(1);
    f.emit({ sessionId: "s", events: [user("one", 1), say("r1"), user("two", 2), tool("t", "Bash")] });
    expect(turnsOf(el).length).toBe(2);
    expect(turnsOf(el)[0]).toBe(first);
    expect(el.querySelector<HTMLElement>(".nc-transcript-bar")!.hidden).toBe(true);
    f.emit({ sessionId: "s", events: [user("one", 1), say("r1"), user("two", 2), tool("t", "Bash", "ok"), say("r2")] });
    expect(turnsOf(el).length).toBe(2);
    expect(turnsOf(el)[1]!.querySelector(".nc-turn-row[data-who=assistant]")!.textContent).toContain("r2");
    expect(f.listeners.size).toBe(1);
    h.destroy();
    expect(f.listeners.size).toBe(0);
    expect(el.querySelector(".nc-transcript")).toBeNull();
  });

  test("reveal forces Full, loads back to the turn and finds the step", async () => {
    const f = fake(turnSteps(30));
    const el = document.createElement("div");
    const h = mountTranscript(el, { ctx: f.ctx, sessionId: "r", mode: "compact", onTopic: f.onTopic });
    await h.ready;
    expect(turnsOf(el).length).toBe(20);
    expect(h.reveal({ toolUseId: "t3" })).toBe(true);
    expect(turnsOf(el).length).toBe(28);
    expect(el.querySelector(".ag-transcript")!.getAttribute("data-mode")).toBe("full");
    expect(el.querySelector('[data-tool-use-id="t3"]')).not.toBeNull();
    expect(h.reveal({ toolUseId: "nope" })).toBe(false);
    h.destroy();
  });
});
