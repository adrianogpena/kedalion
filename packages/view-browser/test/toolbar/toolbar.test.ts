import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { loadElements } from "../elements";
import { fakeCtx, tick, type FakeCtx } from "../state/fakes";

useDom();

let mountToolbar: typeof import("../../src/toolbar/index").mountToolbar;
let originMatches: typeof import("../../src/toolbar/sites").originMatches;

beforeAll(async () => {
  await loadElements();
  ({ mountToolbar } = await import("../../src/toolbar/index"));
  ({ originMatches } = await import("../../src/toolbar/sites"));
});

function tabInfo(over: Partial<BrowserTabInfo> = {}): BrowserTabInfo {
  return {
    id: "t1",
    targetId: "x1",
    url: "https://example.com/a",
    title: "A",
    loading: false,
    canGoBack: true,
    canGoForward: false,
    owner: "user",
    openedBy: "user",
    openedAt: 0,
    lastUsedAt: 0,
    pinned: null,
    ...over,
  };
}

let host: HTMLElement;
let f: FakeCtx;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  host.remove();
  document.body.querySelectorAll(".nc-menu").forEach((m) => m.remove());
});

async function show(tabs: BrowserTabInfo[], favorites: string[] = [], over: Parameters<typeof fakeCtx>[0] = {}): Promise<void> {
  f = fakeCtx({ ...over, replies: { "favorites.get": { favorites }, ...over.replies } });
  await tick();
  f.push({ type: "tabs", tabs, active: tabs[0]?.id });
}

const btn = (act: string) => host.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!;
const item = (id: string) => host.querySelector<HTMLButtonElement>(`.nc-menu [data-action="${id}"]`)!;
const navCalls = () => f.calls.filter((c) => c.name === "tabs.navigate").map((c) => c.input);

test("back, forward and reload call tabs.navigate and follow the tab flags", async () => {
  await show([tabInfo()]);
  mountToolbar(host, f.ctx);
  expect(btn("back").disabled).toBe(false);
  expect(btn("forward").disabled).toBe(true);
  btn("back").click();
  btn("reload").click();
  await tick();
  expect(navCalls()).toEqual([
    { id: "t1", action: "back" },
    { id: "t1", action: "reload" },
  ]);
});

test("reload becomes stop while loading", async () => {
  await show([tabInfo({ loading: true })]);
  mountToolbar(host, f.ctx);
  expect(btn("reload").getAttribute("aria-label")).toBe("Stop");
  btn("reload").click();
  await tick();
  expect(navCalls()).toEqual([{ id: "t1", action: "stop" }]);
});

test("without a tab the buttons are disabled", async () => {
  await show([]);
  mountToolbar(host, f.ctx, { devtools: { open: signal(false), toggle() {} } });
  for (const a of ["back", "forward", "reload", "star", "devtools"]) expect(btn(a).disabled).toBe(true);
});

test("the address box shows the url, empty for about:blank, and Enter opens the raw text", async () => {
  await show([tabInfo()]);
  mountToolbar(host, f.ctx);
  const addr = host.querySelector("nc-address")!;
  const input = host.querySelector("input")!;
  expect(addr.getAttribute("value")).toBe("https://example.com/a");
  addr.dispatchEvent(new CustomEvent("nc-navigate", { detail: { url: "cats", text: "cats" }, bubbles: true }));
  await tick();
  expect(navCalls()).toEqual([{ id: "t1", url: "cats" }]);
  f.push({ type: "tabs", tabs: [tabInfo({ url: "about:blank" })], active: "t1" });
  expect(addr.getAttribute("value")).toBe("");
  expect(input).toBeTruthy();
});

test("unsent address text survives a tabs message while focused", async () => {
  await show([tabInfo()]);
  mountToolbar(host, f.ctx);
  const input = host.querySelector("input")!;
  input.focus();
  input.value = "typed";
  f.push({ type: "tabs", tabs: [tabInfo({ url: "https://example.com/b", title: "B" })], active: "t1" });
  expect(input.value).toBe("typed");
});

test("DevTools toggle: disabled without devtools, calls toggle with it", async () => {
  await show([tabInfo()]);
  const h1 = mountToolbar(host, f.ctx);
  expect(btn("devtools").disabled).toBe(true);
  h1.dispose();
  let n = 0;
  const open = signal(false);
  mountToolbar(host, f.ctx, { devtools: { open, toggle: () => void n++ } });
  expect(btn("devtools").disabled).toBe(false);
  btn("devtools").click();
  expect(n).toBe(1);
  open.set(true);
  expect(btn("devtools").getAttribute("aria-pressed")).toBe("true");
});

test("star adds the address, is filled on an exact match and removes it", async () => {
  await show([tabInfo()]);
  mountToolbar(host, f.ctx);
  expect(btn("star").getAttribute("aria-pressed")).toBe("false");
  btn("star").click();
  await tick();
  expect(f.calls.filter((c) => c.name === "favorites.set").map((c) => c.input)).toEqual([{ favorites: ["https://example.com/a"] }]);
  expect(btn("star").getAttribute("aria-pressed")).toBe("true");
  btn("star").click();
  await tick();
  expect(f.calls.filter((c) => c.name === "favorites.set").at(-1)!.input).toEqual({ favorites: [] });
});

test("star is disabled off http(s) and refuses at 500 with the notice", async () => {
  await show([tabInfo({ url: "file:///c:/a.html" })]);
  mountToolbar(host, f.ctx);
  expect(btn("star").disabled).toBe(true);
  host.remove();
  host = document.createElement("div");
  document.body.append(host);
  const full = Array.from({ length: 500 }, (_, i) => `https://s${i}.test/`);
  await show([tabInfo()], full);
  mountToolbar(host, f.ctx);
  btn("star").click();
  await tick();
  expect(f.notices).toEqual(["The favorites list is full."]);
  expect(f.calls.some((c) => c.name === "favorites.set")).toBe(false);
});

test("More: open in system browser, http(s) only, failure on the error bar", async () => {
  await show([tabInfo()]);
  const opened: string[] = [];
  mountToolbar(host, f.ctx, { openExternal: async (u) => void opened.push(u) });
  item("external").click();
  await tick();
  expect(opened).toEqual(["https://example.com/a"]);
  host.replaceChildren();
  mountToolbar(host, f.ctx, {
    openExternal: async () => {
      throw new Error("no");
    },
  });
  item("external").click();
  await tick();
  expect(f.errors.at(-1)).toBe("Could not open the system browser.");
  host.replaceChildren();
  f.push({ type: "tabs", tabs: [tabInfo({ url: "file:///c:/a.html" })], active: "t1" });
  mountToolbar(host, f.ctx);
  expect(item("external").disabled).toBe(true);
});

test("More: copy address says Copied, new tab opens a blank tab", async () => {
  await show([tabInfo()]);
  const copied: string[] = [];
  mountToolbar(host, f.ctx, { copy: async (t) => void copied.push(t) });
  item("copy").click();
  await tick();
  expect(copied).toEqual(["https://example.com/a"]);
  expect(f.notices).toEqual(["Copied"]);
  item("newtab").click();
  await tick();
  expect(f.calls.find((c) => c.name === "tabs.open")!.input).toEqual({ url: "", activate: true });
});

test("Learn this site toggles the origin in browser.knowledgeSites", async () => {
  await show([tabInfo()]);
  let list: string[] = ["http://localhost:*"];
  const saved: string[][] = [];
  mountToolbar(host, f.ctx, {
    knowledge: {
      get: () => list,
      save: async (l) => {
        list = l;
        saved.push(l);
      },
    },
  });
  expect(item("learn").getAttribute("aria-checked")).toBe("false");
  item("learn").click();
  await tick();
  expect(saved).toEqual([["http://localhost:*", "https://example.com"]]);
  expect(item("learn").getAttribute("aria-checked")).toBe("true");
  item("learn").click();
  await tick();
  expect(saved.at(-1)).toEqual(["http://localhost:*"]);
});

test("origin patterns use * as a wildcard", () => {
  expect(originMatches("https://*.atlassian.net", "https://a.atlassian.net")).toBe(true);
  expect(originMatches("http://localhost:*", "http://localhost:3000")).toBe(true);
  expect(originMatches("https://a.test", "https://b.test")).toBe(false);
});
