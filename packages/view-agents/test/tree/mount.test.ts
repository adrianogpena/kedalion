import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { AgentSessionView, AgentsTree, AgentsTreePatch } from "@kedalion/contract/agents";
import { provide } from "../../../ui/src/core/services";
import { useDom } from "../../../ui/test/dom";
import { createCtx, type AgentsCtx } from "../../src/ctx";
import { createAgentsStore, type AgentsStore } from "../../src/state/store";
import { mountTree } from "../../src/tree/mount";

useDom();

const notices: string[] = [];
beforeAll(() => {
  provide("notify", { toast() {}, notice: (t) => notices.push(t), errorBar() {} });
});

function sess(id: string, over: Partial<AgentSessionView> = {}): AgentSessionView {
  return {
    id,
    account: "a1",
    project: "p1",
    cwd: null,
    gitBranch: null,
    name: null,
    title: `title ${id}`,
    firstPrompt: null,
    displayName: `title ${id}`,
    updatedAt: 1000,
    pinned: null,
    archived: false,
    status: "idle",
    statusSince: Date.now(),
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
  };
}

let current: AgentsTree;
let patches: AgentsTreePatch[];
let handlers: Record<string, (d: unknown) => void>;
let store: AgentsStore;
let ctx: AgentsCtx;
let host: HTMLElement;
let stop: () => void;
const menus: Array<{ ids: string[] }> = [];

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

async function setup(sessions: AgentSessionView[], tree: Partial<AgentsTree> = {}) {
  current = { folders: [], topOrder: [], sessionOrder: {}, collapsed: {}, sort: "recent", view: "normal", ...tree };
  patches = [];
  handlers = {};
  const call = (async (name: string, input: unknown) => {
    if (name === "tree.get") return structuredClone(current);
    if (name === "tree.patch") {
      const p = input as AgentsTreePatch;
      patches.push(p);
      if (p.op === "collapse") {
        const collapsed = { ...current.collapsed };
        if (p.collapsed) collapsed[p.key] = true;
        else delete collapsed[p.key];
        current = { ...current, collapsed };
      }
      return { ok: true, tree: structuredClone(current) };
    }
    if (name === "projects.list") {
      return {
        projects: [
          { key: "p1", name: "alpha", path: "/p/alpha", position: 0 },
          { key: "p2", name: "beta", path: "/p/beta", position: 1 },
        ],
      };
    }
    if (name === "accounts.list") return { accounts: [], active: "" };
    throw new Error(name);
  }) as never;
  store = createAgentsStore({
    onTopic: (n, fn) => {
      handlers[n] = fn;
      return () => {};
    },
    call,
  });
  ctx = { ...createCtx(store), call };
  handlers["agents.sessions"]!(sessions);
  await store.ready;
  host = document.createElement("div");
  document.body.append(host);
  stop = mountTree(host, ctx, { rowMenu: (ids) => menus.push({ ids }) });
  await flush();
}

beforeEach(() => {
  notices.length = 0;
  menus.length = 0;
});
afterEach(() => {
  stop?.();
  store?.dispose();
  host?.remove();
});

const rowEls = () => [...host.querySelectorAll<HTMLElement>(".nc-tree-row")];
const keys = () => rowEls().map((r) => r.dataset.key);
const row = (key: string) => rowEls().find((r) => r.dataset.key === key)!;

function drag(from: string, to: string) {
  row(from).dispatchEvent(new Event("dragstart", { bubbles: true }));
  row(to).dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
  row(to).dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
}

test("renders projects and sessions with level, status mark and selection state", async () => {
  await setup([sess("a", { updatedAt: 30, status: "running" }), sess("b", { updatedAt: 20 }), sess("c", { project: "p2", updatedAt: 10 })]);
  expect(keys()).toEqual(["p:p1", "s:a", "s:b", "p:p2", "s:c"]);
  expect(row("p:p1").getAttribute("aria-level")).toBe("1");
  expect(row("p:p1").getAttribute("aria-expanded")).toBe("true");
  expect(row("s:a").getAttribute("aria-level")).toBe("2");
  expect(row("s:a").querySelector("[data-status]")?.getAttribute("data-status")).toBe("running");
  expect(row("s:b").querySelector("[data-status]")?.getAttribute("data-status")).toBe("idle");
  expect(row("s:a").title).toContain("Working");
  expect(host.querySelector(".nc-tree")?.getAttribute("role")).toBe("tree");
});

test("a click selects the session and moves the pane focus; ctrl-click toggles the check", async () => {
  await setup([sess("a", { updatedAt: 30 }), sess("b", { updatedAt: 20 })]);
  row("s:a").click();
  expect(ctx.selection.get()).toEqual(["a"]);
  expect(ctx.focus.get()).toEqual({ kind: "session", id: "a" });
  expect(row("s:a").getAttribute("aria-selected")).toBe("true");
  row("s:b").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
  expect(ctx.selection.get()).toEqual(["a", "b"]);
  expect(ctx.focus.get()).toEqual({ kind: "session", id: "a" });
  expect(row("s:b").hasAttribute("data-checked")).toBe(true);
  row("s:b").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
  expect(ctx.selection.get()).toEqual(["a"]);
});

test("focus changed elsewhere marks the row selected", async () => {
  await setup([sess("a"), sess("b", { updatedAt: 1 })]);
  ctx.open({ kind: "session", id: "b" });
  expect(row("s:b").getAttribute("aria-selected")).toBe("true");
  expect(row("s:a").getAttribute("aria-selected")).toBe("false");
});

test("clicking a collapsed project selects it and expands it; the chevron writes a collapse patch", async () => {
  await setup([sess("a")], { collapsed: { "project:p1": true } });
  expect(keys()).toEqual(["p:p1", "p:p2"]);
  expect(row("p:p1").querySelector(".nc-tree-roll [data-status]")?.getAttribute("data-status")).toBe("idle");
  row("p:p1").click();
  expect(ctx.focus.get()).toEqual({ kind: "project", key: "p1" });
  await flush();
  expect(patches).toEqual([{ op: "collapse", key: "project:p1", collapsed: false }]);
  expect(keys()).toContain("s:a");
  row("p:p1").querySelector<HTMLElement>(".nc-tree-chev")!.click();
  await flush();
  expect(patches.at(-1)).toEqual({ op: "collapse", key: "project:p1", collapsed: true });
  expect(keys()).not.toContain("s:a");
});

test("context menu passes the checked ids when the row is among them", async () => {
  await setup([sess("a", { updatedAt: 2 }), sess("b", { updatedAt: 1 })]);
  ctx.selection.set(["a", "b"]);
  row("s:b").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 6 }));
  expect(menus.at(-1)?.ids).toEqual(["a", "b"]);
  ctx.selection.set([]);
  row("s:b").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  expect(menus.at(-1)?.ids).toEqual(["b"]);
  row("p:p1").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  expect(menus.at(-1)?.ids).toEqual(["project:p1"]);
});

test("dropping a session on another writes move patches", async () => {
  await setup([sess("a", { updatedAt: 3 }), sess("b", { updatedAt: 2 }), sess("c", { updatedAt: 1 })]);
  drag("s:a", "s:c");
  await flush();
  expect(patches).toEqual([
    { op: "move", kind: "session", id: "a", dir: 1, displayed: ["a", "b", "c"] },
    { op: "move", kind: "session", id: "a", dir: 1, displayed: ["b", "a", "c"] },
  ]);
});

test("dropping a project on a folder moves it in; the active view refuses with a notice", async () => {
  await setup([sess("a"), sess("c", { project: "p2" })], { folders: [{ id: "f1", name: "Work", items: [] }] });
  drag("p:p1", "f:f1");
  await flush();
  expect(patches).toEqual([{ op: "moveToFolder", keys: ["p1"], folder: "f1" }]);
  expect(notices).toEqual(['Moved project to "Work"']);
  stop();
  host.remove();
  notices.length = 0;
  await setup([sess("a", { updatedAt: 2 }), sess("b", { updatedAt: 1 })], { view: "active" });
  drag("s:a", "s:b");
  await flush();
  expect(patches).toEqual([]);
  expect(notices).toEqual(["Switch to the normal view to reorder."]);
});

test("the disposer removes the tree", async () => {
  await setup([sess("a")]);
  stop();
  expect(host.querySelector(".nc-tree")).toBeNull();
});
