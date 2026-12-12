import { describe, expect, test } from "bun:test";
import type { TraceStep } from "@kedalion/contract/agents";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import type { AgentsCtx, InsightTab, PaneTarget } from "../../src/ctx";
import { mountInsight } from "../../src/insight";
import { filesView, mountTrajectory } from "../../src/trajectory";
import { filesOf, type Step } from "../../src/trajectory/model";

useDom();

const user = (text: string): TraceStep => ({ kind: "user", label: text, detail: text, ts: 1000 });
const tool = (name: string, extra: Record<string, unknown> = {}): TraceStep => ({ kind: "tool", tool: name, label: `${name} call`, detail: name, durationMs: 100, area: "files", ...extra });

function fake(initial: TraceStep[] | "fail", extra: Record<string, unknown> = {}) {
  const calls: { name: string; input: unknown }[] = [];
  const sessions = signal<unknown[]>([{ id: "s1", status: "running", ...extra }]);
  const focus = signal<PaneTarget | null>(null);
  const opened: PaneTarget[] = [];
  const ctx = {
    store: { sessions },
    focus,
    selection: signal<string[]>(["s1"]),
    open: (t: PaneTarget) => {
      opened.push(t);
      focus.set(t);
    },
    call: async (name: string, input: unknown) => {
      calls.push({ name, input });
      if (name === "trace") {
        if (initial === "fail") throw new Error("x");
        return { steps: initial };
      }
      if (name === "trace.files") return { status: { "a.ts": "modified" }, disk: { "a.ts": "changed" } };
      return { ok: true };
    },
  } as unknown as AgentsCtx;
  const listeners = new Set<(d: unknown) => void>();
  const onTopic = (_n: string, fn: (d: unknown) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  return { ctx, calls, opened, onTopic, push: (steps: TraceStep[]) => listeners.forEach((fn) => fn({ steps })), listeners };
}

const rowsOf = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(".tj-step")];

describe("mountTrajectory", () => {
  test("loads the trace and lists steps newest first with the newest picked", async () => {
    const f = fake([user("hello"), tool("Read"), tool("Bash", { area: "shell", error: true })]);
    const el = document.createElement("div");
    document.body.append(el);
    const h = mountTrajectory(el, { ctx: f.ctx, sessionId: "s1", onTopic: f.onTopic });
    await h.ready;
    const rows = rowsOf(el);
    expect(rows.map((r) => r.dataset.i)).toEqual(["2", "1", "0"]);
    expect(rows[0]!.getAttribute("aria-current")).toBe("true");
    expect(el.querySelector(".tj-count")!.textContent).toBe("3/3");
    expect(el.querySelector(".tj-meta-grid")!.textContent).toContain("3/3");
    h.destroy();
  });

  test("a live push appends a step and keeps the pick when an older one is picked", async () => {
    const f = fake([user("hello"), tool("Read")]);
    const el = document.createElement("div");
    document.body.append(el);
    const h = mountTrajectory(el, { ctx: f.ctx, sessionId: "s1", onTopic: f.onTopic });
    await h.ready;
    f.push([user("hello"), tool("Read"), tool("Grep")]);
    expect(rowsOf(el)).toHaveLength(3);
    expect(rowsOf(el)[0]!.getAttribute("aria-current")).toBe("true");

    rowsOf(el)[2]!.click();
    f.push([user("hello"), tool("Read"), tool("Grep"), tool("Glob")]);
    const rows = rowsOf(el);
    expect(rows).toHaveLength(4);
    expect(rows[3]!.getAttribute("aria-current")).toBe("true");
    const newest = [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "1 new");
    expect(newest?.hidden).toBe(false);
    newest!.click();
    expect(rowsOf(el)[0]!.getAttribute("aria-current")).toBe("true");
    h.destroy();
    expect(f.listeners.size).toBe(0);
  });

  test("shows the failure with Retry, then the data", async () => {
    const f = fake("fail");
    const el = document.createElement("div");
    document.body.append(el);
    const h = mountTrajectory(el, { ctx: f.ctx, sessionId: "s1", onTopic: f.onTopic });
    await h.ready;
    expect(el.querySelector(".nc-error")).not.toBeNull();
    expect(el.querySelector('[data-act="retry"]')).not.toBeNull();
    h.destroy();
  });

  test("states without a session and without steps", async () => {
    const f = fake([]);
    const a = document.createElement("div");
    document.body.append(a);
    mountTrajectory(a, { ctx: f.ctx, sessionId: "", onTopic: f.onTopic });
    expect(a.textContent).toContain("Select a session to see its trajectory.");
    const b = document.createElement("div");
    document.body.append(b);
    await mountTrajectory(b, { ctx: f.ctx, sessionId: "s1", onTopic: f.onTopic }).ready;
    expect(b.textContent).toContain("No messages or tool calls yet.");
  });

  test("does not follow the topic while the session is starting", async () => {
    const f = fake([user("a")], { lifecycle: "starting" });
    const el = document.createElement("div");
    document.body.append(el);
    await mountTrajectory(el, { ctx: f.ctx, sessionId: "s1", onTopic: f.onTopic }).ready;
    expect(f.listeners.size).toBe(0);
  });

  test("j and k move the pick; the stats tab shows tiles", async () => {
    const f = fake([user("a"), tool("Read"), tool("Grep")]);
    const el = document.createElement("div");
    document.body.append(el);
    const h = mountTrajectory(el, { ctx: f.ctx, sessionId: "s1", onTopic: f.onTopic });
    await h.ready;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "j" }));
    expect(rowsOf(el)[1]!.getAttribute("aria-current")).toBe("true");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "k" }));
    expect(rowsOf(el)[0]!.getAttribute("aria-current")).toBe("true");
    el.querySelector<HTMLElement>('[data-tab="stats"]')!.click();
    expect(el.querySelectorAll(".nc-stat")).toHaveLength(6);
    h.destroy();
  });
});

describe("filesView", () => {
  const steps = [user("p"), tool("Edit", { file: "a.ts", edits: [{ old: "one\ntwo", new: "one\nthree\nfour" }] }), tool("Read", { file: "b.ts" })] as Step[];

  test("rows show line counts, states and git/disk badges", () => {
    const v = filesView({ steps, info: { status: { "a.ts": "modified" }, disk: { "a.ts": "changed" } } });
    const a = v.el.querySelector<HTMLElement>('[data-path="a.ts"]')!;
    expect(a.querySelector(".tj-counts")!.textContent).toBe("+2 −1");
    expect(a.textContent).toContain("git: modified");
    expect(a.textContent).toContain("changed");
    expect(v.el.querySelector('[data-path="b.ts"] .tj-counts')).toBeNull();
    v.destroy();
  });

  test("opening a file builds one diff per edit and the filter narrows the list", () => {
    const made: { before: string; after: string }[] = [];
    const v = filesView({
      steps,
      diff: (_el, c) => {
        made.push({ before: c.before, after: c.after });
        return { destroy() {} } as never;
      },
    });
    const a = v.el.querySelector<HTMLDetailsElement>('[data-path="a.ts"]')!;
    a.open = true;
    a.dispatchEvent(new Event("toggle"));
    expect(made).toEqual([{ before: "one\ntwo", after: "one\nthree\nfour" }]);
    const read = v.el.querySelector<HTMLInputElement>('input[value="read"]')!;
    read.checked = true;
    read.dispatchEvent(new Event("change"));
    expect([...v.el.querySelectorAll(".tj-file")].map((d) => d.getAttribute("data-path"))).toEqual(["b.ts"]);
    expect(filesOf(steps)).toHaveLength(2);
    v.destroy();
  });

  test("no files shows the empty line", () => {
    expect(filesView({ steps: [user("p")] as Step[] }).el.textContent).toBe("No files.");
  });
});

describe("mountInsight", () => {
  const mk = (id: string, log: string[]): InsightTab => ({
    id,
    title: id,
    mount: (el, _c, s) => {
      log.push(`+${id}:${s}`);
      el.textContent = id;
      return () => log.push(`-${id}`);
    },
  });

  test("mounts the tab of the focus, switches on g t / g a and goes back with Esc", () => {
    const f = fake([]);
    const log: string[] = [];
    f.ctx.focus.set({ kind: "insight", tab: "trajectory", sessionId: "s1" });
    const el = document.createElement("div");
    document.body.append(el);
    const stop = mountInsight(el, f.ctx, [mk("trajectory", log), mk("activity", log), mk("usage", log)]);
    expect(log).toEqual(["+trajectory:s1"]);
    expect(el.querySelectorAll('[role="tab"]')).toHaveLength(3);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "g" }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(log).toEqual(["+trajectory:s1", "-trajectory", "+activity:s1"]);
    expect(el.querySelector('[role="tab"][aria-selected="true"]')!.getAttribute("data-id")).toBe("activity");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(f.opened.at(-1)).toEqual({ kind: "session", id: "s1" });
    stop();
    expect(log.at(-1)).toBe("-activity");
  });
});
