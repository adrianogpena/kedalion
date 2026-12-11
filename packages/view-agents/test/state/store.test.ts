import { describe, expect, test } from "bun:test";
import type { AgentsRoutes, AgentSessionView, AgentsTree } from "@kedalion/contract/agents";
import { createAgentsStore } from "../../src/state/store";

const tree = (over: Partial<AgentsTree> = {}): AgentsTree => ({
  folders: [],
  topOrder: ["p"],
  sessionOrder: {},
  collapsed: {},
  sort: "manual",
  view: "normal",
  ...over,
});

const row = (id: string, status: AgentSessionView["status"] = "idle"): AgentSessionView => ({
  id,
  account: "a",
  project: "p",
  cwd: null,
  gitBranch: null,
  name: null,
  title: null,
  firstPrompt: null,
  displayName: id,
  updatedAt: 1,
  pinned: null,
  archived: false,
  status,
  statusSince: 1,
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
});

function setup(opts: { get?: AgentsTree; patch?: (p: unknown) => Promise<unknown> } = {}) {
  const handlers = new Map<string, Set<(d: unknown) => void>>();
  const calls: { name: string; input: unknown }[] = [];
  const store = createAgentsStore({
    onTopic(name, fn) {
      const set = handlers.get(name) ?? new Set();
      handlers.set(name, set);
      set.add(fn);
      return () => void set.delete(fn);
    },
    call: (async (name: keyof AgentsRoutes, input: unknown) => {
      calls.push({ name, input });
      if (name === "tree.get") return opts.get ?? tree();
      if (name === "tree.patch") return opts.patch ? opts.patch(input) : { ok: true, tree: tree() };
      return { ok: true };
    }) as never,
  });
  const emit = (name: string, data: unknown) => {
    for (const fn of [...(handlers.get(name) ?? [])]) fn(data);
  };
  const live = (name: string) => handlers.get(name)?.size ?? 0;
  return { store, emit, calls, live };
}

describe("agents store", () => {
  test("initial snapshot frames fill the signals and ready resolves", async () => {
    const { store, emit } = setup({ get: tree({ sort: "recent" }) });
    emit("agents.sessions", [row("s1"), row("s2")]);
    emit("agents.usage", { display: { currency: "USD", rate: 1, noRate: false } });
    emit("agents.git", { "/x": { branch: "main", ahead: 0, behind: 0, dirty: 1 } });
    emit("agents.accountPrefs", { a: { planKind: "budget" } });
    await store.ready;
    expect(store.sessions.get().map((r) => r.id)).toEqual(["s1", "s2"]);
    expect(store.usage.get()?.display.currency).toBe("USD");
    expect(store.git.get()["/x"]?.dirty).toBe(1);
    expect(store.accountPrefs.get().a?.planKind).toBe("budget");
    expect(store.tree.get()?.sort).toBe("recent");
  });

  test("topic frames replace the signals; a status frame also updates session rows", async () => {
    const { store, emit } = setup();
    emit("agents.sessions", [row("s1", "idle"), row("s2", "running")]);
    await store.ready;
    emit("agents.status", { s1: "needs-you", s2: "running" });
    expect(store.status.get().s1).toBe("needs-you");
    expect(store.sessions.get().map((r) => r.status)).toEqual(["needs-you", "running"]);
    emit("agents.sessions", [row("s3")]);
    expect(store.sessions.get().map((r) => r.id)).toEqual(["s3"]);
  });

  test("a collapse patch shows at once, then the server copy replaces it", async () => {
    let release: (v: unknown) => void = () => {};
    const { store, calls } = setup({
      patch: () => new Promise((r) => (release = r)),
    });
    await new Promise((r) => setTimeout(r, 0));
    const done = store.patchTree({ op: "collapse", key: "project:p", collapsed: true });
    expect(store.tree.get()?.collapsed).toEqual({ "project:p": true });
    await new Promise((r) => setTimeout(r, 0));
    release({ ok: true, tree: tree({ collapsed: { "project:p": true, "folder:f": true } }) });
    const reply = await done;
    expect(reply.ok).toBe(true);
    expect(store.tree.get()?.collapsed).toEqual({ "project:p": true, "folder:f": true });
    expect(calls.filter((c) => c.name === "tree.patch")).toHaveLength(1);
  });

  test("a failed patch restores the previous tree and rejects", async () => {
    const { store } = setup({ patch: () => Promise.reject(new Error("down")) });
    await new Promise((r) => setTimeout(r, 0));
    const before = store.tree.get();
    await expect(store.patchTree({ op: "sort", value: "recent" })).rejects.toThrow("down");
    expect(store.tree.get()).toBe(before);
  });

  test("dispose unsubscribes and later frames change nothing", async () => {
    const { store, emit, live } = setup();
    emit("agents.sessions", [row("s1")]);
    await store.ready;
    expect(live("agents.sessions")).toBe(1);
    store.dispose();
    for (const name of ["agents.sessions", "agents.status", "agents.usage", "agents.git", "agents.accountPrefs"]) expect(live(name)).toBe(0);
    emit("agents.sessions", [row("s2")]);
    expect(store.sessions.get().map((r) => r.id)).toEqual(["s1"]);
  });
});
