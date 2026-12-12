import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { AgentSessionView, AgentsTree } from "@kedalion/contract/agents";
import { provide } from "../../../ui/src/core/services";
import { useDom } from "../../../ui/test/dom";
import { createCtx, type AgentsCtx } from "../../src/ctx";
import { mountAgents } from "../../src/host/view";
import { createAgentsStore } from "../../src/state/store";
import { sess } from "../sidebar/fixtures";

useDom();

beforeAll(() => {
  provide("notify", { toast() {}, notice() {}, errorBar() {} });
});

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const tree: AgentsTree = { folders: [], topOrder: [], sessionOrder: {}, collapsed: {}, sort: "recent", view: "normal" };

let handlers: Record<string, (d: unknown) => void>;
let ctx: AgentsCtx;
let puts: Array<[string, unknown]>;
let host: HTMLElement;
let stop: () => void;

async function setup(rows: AgentSessionView[]): Promise<void> {
  handlers = {};
  puts = [];
  const call = (async (name: string) => {
    if (name === "tree.get") return structuredClone(tree);
    if (name === "tree.patch") return { ok: true, tree: structuredClone(tree) };
    if (name === "projects.list") return { projects: [] };
    if (name === "accounts.list") return { accounts: [], active: "" };
    return { ok: true };
  }) as never;
  const store = createAgentsStore({
    onTopic: (n, fn) => {
      handlers[n] = fn;
      return () => {};
    },
    call,
  });
  ctx = { ...createCtx(store), call, search: async () => {} };
  handlers["agents.sessions"]!(rows);
  await store.ready;
  host = document.createElement("div");
  document.body.append(host);
  stop = mountAgents(host, { ctx, uiState: { get: async () => undefined, put: (k, v) => void puts.push([k, v]) } });
  await flush();
}

beforeEach(() => {
  document.body.replaceChildren();
});

afterEach(() => {
  stop?.();
});

test("mounts sidebar, sash and pane, and removes them on dispose", async () => {
  await setup([sess({ id: "a", title: "alpha" })]);
  expect(host.querySelector(".ag-fill > .ag-side .ag-sidebar")).not.toBeNull();
  expect(host.querySelector(".ag-fill > .ag-sash")).not.toBeNull();
  expect(host.querySelector(".ag-fill > .ag-main .ag-pane")).not.toBeNull();
  expect(host.querySelector(".ag-ucard")).not.toBeNull();
  stop();
  expect(host.querySelector(".ag-fill")).toBeNull();
});

test("a focus change swaps the pane", async () => {
  await setup([sess({ id: "a", title: "alpha" })]);
  const before = host.querySelector(".ag-pane-view");
  ctx.focus.set({ kind: "trash" });
  await flush();
  const after = host.querySelector(".ag-pane-view");
  expect(after).not.toBe(before);
  ctx.focus.set(null);
  await flush();
  expect(host.querySelector(".ag-pane-view")).not.toBe(after);
});

test("the sash keys resize the sidebar and store the width", async () => {
  await setup([]);
  const sash = host.querySelector<HTMLElement>(".ag-sash")!;
  sash.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(ctx.ui.get().widths.sidebar).toBe(276);
  expect((host.querySelector(".ag-fill") as HTMLElement).style.getPropertyValue("--ag-side")).toBe("276px");
  sash.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(ctx.ui.get().widths.sidebar).toBe(260);
});

test("hiding the sidebar marks the root", async () => {
  await setup([]);
  ctx.ui.set({ ...ctx.ui.get(), sidebarHidden: true });
  expect(host.querySelector(".ag-fill")!.getAttribute("data-hidden")).toBe("1");
});
