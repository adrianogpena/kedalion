import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { AgentSessionView, AgentsTree, SearchLine } from "@kedalion/contract/agents";
import { provide } from "../../../ui/src/core/services";
import { useDom } from "../../../ui/test/dom";
import { createCtx, type AgentsCtx } from "../../src/ctx";
import { mountSidebar } from "../../src/sidebar/mount";
import { stateFor } from "../../src/sidebar/state";
import { createAgentsStore, type AgentsStore } from "../../src/state/store";
import { sess } from "./fixtures";

useDom();

const notices: string[] = [];
beforeAll(() => {
  provide("notify", { toast() {}, notice: (t) => notices.push(t), errorBar() {} });
});

let ctx: AgentsCtx;
let store: AgentsStore;
let host: HTMLElement;
let stop: () => void;
let handlers: Record<string, (d: unknown) => void>;
let rowMenus: string[][];
let searchLines: SearchLine[];
let calls: Array<{ name: string; input: unknown }>;

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function setup(sessions: AgentSessionView[], tree: Partial<AgentsTree> = {}) {
  handlers = {};
  calls = [];
  rowMenus = [];
  searchLines = [];
  const current: AgentsTree = { folders: [], topOrder: [], sessionOrder: {}, collapsed: {}, sort: "recent", view: "normal", ...tree };
  const call = (async (name: string, input: unknown) => {
    calls.push({ name, input });
    if (name === "tree.get") return structuredClone(current);
    if (name === "tree.patch") return { ok: true, tree: structuredClone(current) };
    if (name === "projects.list") return { projects: [{ key: "p1", name: "alpha", path: "/p/alpha", position: 0 }] };
    if (name === "accounts.list") return { accounts: [], active: "" };
    return { ok: true };
  }) as never;
  store = createAgentsStore({
    onTopic: (n, fn) => {
      handlers[n] = fn;
      return () => {};
    },
    call,
  });
  ctx = {
    ...createCtx(store),
    call,
    search: async (_q: string, onLine: (l: SearchLine) => void) => {
      for (const l of searchLines) onLine(l);
    },
  };
  handlers["agents.sessions"]!(sessions);
  await store.ready;
  host = document.createElement("div");
  document.body.append(host);
  stop = mountSidebar(host, ctx, {
    batchBar: () => () => {},
    rowMenu: (ids) => rowMenus.push(ids),
    uiState: { get: async () => null, put() {} },
  });
  await flush();
}

beforeEach(() => {
  notices.length = 0;
});
afterEach(() => {
  stop?.();
  store?.dispose();
  host?.remove();
});

const rowKeys = () => [...host.querySelectorAll<HTMLElement>(".nc-tree-row")].map((r) => r.dataset.key);
const row = (key: string) => [...host.querySelectorAll<HTMLElement>(".nc-tree-row")].find((r) => r.dataset.key === key)!;
const three = () => [sess("a", { title: "alpha one" }), sess("b", { title: "beta two" }), sess("c", { title: "gamma three" })];

test("lists the sessions with the card count", async () => {
  await setup(three());
  expect(rowKeys()).toContain("s:a");
  expect(host.querySelector(".nc-scard > summary .nc-count")!.textContent).toBe("3");
});

test("typing in the search box hides rows that do not match and shows the empty line", async () => {
  await setup(three());
  const input = host.querySelector<HTMLInputElement>("input[type=search]")!;
  input.value = "gam";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
  expect(rowKeys().filter((k) => k?.startsWith("s:"))).toEqual(["s:c"]);
  input.value = "zzz";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
  expect(rowKeys().filter((k) => k?.startsWith("s:"))).toEqual([]);
  expect(host.querySelector(".ag-sb-status")!.textContent).toContain("Nothing matches the filter");
});

test("full-text search shows the stream snippet after the debounce", async () => {
  await setup(three());
  searchLines = [{ sessionId: "b", snippet: "the needle here" }];
  const input = host.querySelector<HTMLInputElement>("input[type=search]")!;
  input.value = "?needle";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await wait(350);
  expect(rowKeys().filter((k) => k?.startsWith("s:"))).toEqual(["s:b"]);
  expect(host.querySelector(".ag-snip")!.textContent).toBe("the needle here");
});

test("a status filter from the menu shows a chip, the badge and the rows; the chip removes it", async () => {
  await setup([sess("a", { status: "running" }), sess("b", { status: "idle" })]);
  const box = host.querySelector<HTMLInputElement>(".nc-scards-menu input[value=running]")!;
  box.checked = true;
  box.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
  expect(rowKeys().filter((k) => k?.startsWith("s:"))).toEqual(["s:a"]);
  expect(host.querySelector(".nc-chips .nc-chip")!.textContent).toBe("Running");
  expect(host.querySelector(".ag-flt-count")!.textContent).toBe("1");
  host.querySelector<HTMLElement>(".nc-chips .nc-chip")!.click();
  await flush();
  expect(rowKeys().filter((k) => k?.startsWith("s:"))).toEqual(["s:a", "s:b"]);
  expect(host.querySelector<HTMLElement>(".ag-flt-count")!.hidden).toBe(true);
});

test("typed status key in the list toggles the filter, * cycles the time", async () => {
  await setup([sess("a", { status: "running" }), sess("b", { status: "idle" })]);
  row("s:a").focus();
  row("s:a").dispatchEvent(new KeyboardEvent("keydown", { key: "#", bubbles: true, cancelable: true }));
  await flush();
  expect(stateFor(ctx).filters.get().status.has("idle")).toBe(true);
  row("s:b").dispatchEvent(new KeyboardEvent("keydown", { key: "*", bubbles: true, cancelable: true }));
  expect(stateFor(ctx).filters.get().time).toBe("today");
});

test("click, Ctrl+click and Shift+click build the selection", async () => {
  await setup(three());
  row("s:a").click();
  expect(ctx.selection.get()).toEqual(["a"]);
  row("s:c").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
  await flush();
  expect(ctx.selection.get()).toEqual(["a", "b", "c"]);
  row("s:b").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
  await flush();
  expect(ctx.selection.get()).toEqual(["a", "c"]);
});

test("Space checks the focused session and moves to the next row; Esc clears the checks", async () => {
  await setup(three());
  row("s:a").click();
  row("s:a").focus();
  row("s:a").dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
  await flush();
  expect(ctx.focus.get()).toEqual({ kind: "session", id: "b" });
  expect(ctx.selection.get()).toEqual(["a"]);
  row("s:b").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(ctx.selection.get()).toEqual([]);
});

test("the selected session that disappears moves the selection to the row that followed it", async () => {
  await setup(three());
  row("s:b").click();
  await flush();
  handlers["agents.sessions"]!([sess("a", { title: "alpha one" }), sess("c", { title: "gamma three" })]);
  await wait(20);
  expect(ctx.focus.get()).toEqual({ kind: "session", id: "c" });
});

test("loading shows until the stored state has loaded", async () => {
  await setup(three());
  expect(host.querySelector<HTMLElement>(".ag-sb-status")!.hidden).toBe(true);
  ctx.ui.set({ ...ctx.ui.get(), loaded: false });
  expect(host.querySelector(".ag-sb-status")!.textContent).toBe("Loading…");
});
