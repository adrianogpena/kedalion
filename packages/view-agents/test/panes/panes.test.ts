import { describe, expect, test } from "bun:test";
import type { AgentSessionView } from "@kedalion/contract/agents";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import type { ActionMenuItem } from "../../src/actions/model";
import type { AgentsCtx, PaneTarget } from "../../src/ctx";
import { mountPane, type PaneParts } from "../../src/panes";

useDom();

const session = (id: string, over: Partial<AgentSessionView> = {}): AgentSessionView => ({
  id,
  account: "a",
  project: "/p",
  cwd: "/work/proj/sub",
  gitBranch: null,
  name: null,
  title: null,
  firstPrompt: null,
  displayName: `Session ${id}`,
  updatedAt: Date.now(),
  pinned: null,
  archived: false,
  status: "idle",
  statusSince: 0,
  live: false,
  external: false,
  shellOnly: false,
  errorMessage: null,
  contextPercent: null,
  startupContextPercent: null,
  model: null,
  effort: null,
  version: null,
  launchId: null,
  ...over,
});

function setup(sessions: AgentSessionView[]) {
  const calls: { name: string; input: unknown }[] = [];
  const focus = signal<PaneTarget | null>(null);
  const store = {
    sessions: signal(sessions),
    git: signal({}),
    tree: signal<unknown>({ folders: [{ id: "f1", name: "Work", items: ["/p"] }] }),
  };
  const ctx = {
    store,
    focus,
    open: (t: PaneTarget) => focus.set(t),
    call: async (name: string, input: unknown) => {
      calls.push({ name, input });
      if (name === "trace") return { steps: [] };
      if (name === "projects.list") return { projects: [{ key: "/p", path: "/work/proj", name: "Proj", position: 0 }] };
      return { ok: true };
    },
  } as unknown as AgentsCtx;
  const ran: string[] = [];
  const events: string[] = [];
  let prepared: unknown;
  const parts: PaneParts = {
    skills: (el) => {
      el.textContent = "skills page";
      return () => events.push("skills off");
    },
    usage: (el) => {
      el.textContent = "usage page";
      return () => events.push("usage off");
    },
    trash: (el) => {
      el.textContent = "trash page";
      return () => events.push("trash off");
    },
    insight: (el, _c, t) => {
      el.textContent = `insight ${t.tab} ${t.sessionId}`;
      return () => events.push("insight off");
    },
    headActions: (ids): ActionMenuItem[] =>
      ["start", "stop", "restart", "copyId", "copyResponse", "close", "takeover", "newSession", "rename"].map((id) => ({ id, label: id, run: () => void ran.push(`${id}:${ids[0]}`) })),
    takePrepared: () => {
      const p = prepared;
      prepared = undefined;
      return p as never;
    },
    loadTerminal: async () => (_el, o) => {
      events.push("term created");
      void o.open().catch(() => {});
      return { focus() {}, destroy: () => void events.push("term destroyed") };
    },
    openTerminal: async (opts) => {
      events.push(`open ${JSON.stringify(opts.launcher)}`);
      return { session: "pty1", ticket: "t" };
    },
    attachTerminal: async (id) => {
      events.push(`attach ${id}`);
      return { session: "pty2", ticket: "t" };
    },
  };
  const el = document.createElement("div");
  const dispose = mountPane(el, ctx, parts);
  return { el, ctx, focus, store, parts, calls, ran, events, dispose, setPrepared: (p: unknown) => (prepared = p) };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const btn = (el: HTMLElement, act: string) => el.querySelector<HTMLButtonElement>(`button[data-a="${act}"]`);

describe("mountPane", () => {
  test("no focus shows the select empty state", () => {
    const t = setup([]);
    expect(t.el.querySelector(".nc-empty h3")!.textContent).toBe("Select a session");
    t.dispose();
  });

  test("a session that is not listed shows the empty state", () => {
    const t = setup([]);
    t.focus.set({ kind: "session", id: "nope" });
    expect(t.el.querySelector(".nc-empty h3")!.textContent).toBe("Session not found");
    t.dispose();
  });

  test("switching the target disposes the previous pane", async () => {
    const t = setup([session("s1", { live: true, status: "running" })]);
    t.focus.set({ kind: "session", id: "s1" });
    await tick();
    expect(t.events).toContain("term created");
    expect(t.events).toContain("attach s1");
    t.focus.set({ kind: "skills" });
    expect(t.events).toContain("term destroyed");
    expect(t.el.textContent).toContain("skills page");
    t.focus.set({ kind: "usage" });
    expect(t.events).toContain("skills off");
    t.focus.set({ kind: "trash" });
    expect(t.events).toContain("usage off");
    t.focus.set({ kind: "insight", tab: "trajectory", sessionId: "s1" });
    expect(t.events).toContain("trash off");
    expect(t.el.textContent).toContain("insight trajectory s1");
    t.dispose();
    expect(t.events).toContain("insight off");
  });

  test("live pane: head with Stop, Copy response and Trajectory; terminal kept across store updates", async () => {
    const t = setup([session("s1", { live: true, status: "running" })]);
    t.focus.set({ kind: "session", id: "s1" });
    await tick();
    expect(btn(t.el, "stop")).not.toBeNull();
    expect(btn(t.el, "restart")).toBeNull();
    btn(t.el, "stop")!.click();
    expect(t.ran).toEqual(["stop:s1"]);
    t.store.sessions.set([session("s1", { live: true, status: "idle" })]);
    expect(t.events.filter((e) => e === "term created").length).toBe(1);
    expect(t.events).not.toContain("term destroyed");
    btn(t.el, "trajectory")!.click();
    expect(t.focus.get()).toEqual({ kind: "insight", tab: "trajectory", sessionId: "s1" });
    t.dispose();
  });

  test("a prepared launch opens the terminal with its launcher", async () => {
    const t = setup([]);
    const launcher = { kind: "claude", args: { account: "a", launchId: "l", sessionId: "new1", resume: false } };
    t.setPrepared({ ok: true, sessionId: "new1", launchId: "l", cwd: "/work", launcher });
    t.focus.set({ kind: "session", id: "new1" });
    await tick();
    expect(t.events).toContain(`open ${JSON.stringify(launcher)}`);
    t.dispose();
  });

  test("stopped pane: info box and actions call the session actions", async () => {
    const t = setup([session("abc-123", { status: "done", exitCode: 2 })]);
    t.focus.set({ kind: "session", id: "abc-123" });
    expect(t.el.querySelector(".nc-sinfo code")!.textContent).toBe("abc-123");
    expect(t.el.querySelector(".nc-sinfo-fail")!.textContent).toBe("Exit code 2");
    expect(t.el.querySelector(".nc-shead-title")!.textContent).toBe("Session abc-123");
    btn(t.el, "start")!.click();
    btn(t.el, "copyId")!.click();
    expect(t.ran).toEqual(["start:abc-123", "copyId:abc-123"]);
    await tick();
    expect(t.calls.filter((c) => c.name === "trace")).toEqual([{ name: "trace", input: { sessionId: "abc-123" } }]);
    expect(t.el.querySelector(".ag-transcript")!.getAttribute("data-mode")).toBe("full");
    t.dispose();
  });

  test("follow pane: compact transcript through preview, Take over and no Restart", async () => {
    const t = setup([session("e1", { external: true, status: "running" })]);
    t.focus.set({ kind: "session", id: "e1" });
    await tick();
    expect(t.el.querySelector(".ag-transcript")!.getAttribute("data-mode")).toBe("compact");
    expect(t.calls.some((c) => c.name === "preview" && (c.input as { sessionId: string }).sessionId === "e1")).toBe(true);
    expect(t.calls.some((c) => c.name === "trace")).toBe(false);
    expect(btn(t.el, "restart")).toBeNull();
    expect(btn(t.el, "stop")).not.toBeNull();
    btn(t.el, "takeOver")!.click();
    expect(t.ran).toEqual(["takeover:e1"]);
    t.dispose();
  });

  test("hanging follow pane has no Stop and a Close button", async () => {
    const t = setup([session("h1", { external: true, hanging: true })]);
    t.focus.set({ kind: "session", id: "h1" });
    await tick();
    expect(btn(t.el, "stop")).toBeNull();
    btn(t.el, "closeHanging")!.click();
    expect(t.ran).toEqual(["close:h1"]);
    t.dispose();
  });

  test("project pane lists its sessions and starts a new one; a click opens the session", async () => {
    const t = setup([session("s1"), session("s2", { project: "/other" })]);
    t.focus.set({ kind: "project", key: "/p" });
    await tick();
    expect(t.el.querySelector("h2")!.textContent).toBe("Proj");
    expect(t.el.querySelectorAll(".ag-sline").length).toBe(1);
    btn(t.el, "newSession")!.click();
    expect(t.ran).toEqual(["newSession:project:/p"]);
    t.el.querySelector<HTMLButtonElement>(".ag-sline")!.click();
    expect(t.focus.get()).toEqual({ kind: "session", id: "s1" });
    t.dispose();
  });

  test("folder pane lists its projects", async () => {
    const t = setup([session("s1")]);
    t.focus.set({ kind: "folder", id: "f1" });
    await tick();
    expect(t.el.querySelector("h2")!.textContent).toBe("Work");
    expect(t.el.querySelector(".ag-sline small")!.textContent).toBe("1 session");
    t.el.querySelector<HTMLButtonElement>(".ag-sline")!.click();
    expect(t.focus.get()).toEqual({ kind: "project", key: "/p" });
    t.dispose();
  });
});
