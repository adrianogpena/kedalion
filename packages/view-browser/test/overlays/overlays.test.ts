import { describe, expect, test } from "bun:test";
import type { BrowserStatus } from "@kedalion/contract/browser";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { useDom } from "../../../ui/test/dom";
import type { ViewportHandle } from "../../src/ctx";
import { mountOverlays } from "../../src/overlays";
import { fakeCtx, tick } from "../state/fakes";

useDom();

function tabInfo(id: string, dialog = false): BrowserTabInfo {
  return {
    id,
    targetId: `t-${id}`,
    url: "https://a.test/",
    title: id,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    owner: "user",
    openedBy: "user",
    openedAt: 0,
    lastUsedAt: 0,
    pinned: null,
    ...(dialog ? { dialog: true } : {}),
  };
}

function fakeVp() {
  const root = document.createElement("div");
  root.className = "nc-viewport";
  root.innerHTML =
    '<div class="nc-viewport-frame"><div class="nc-viewport-page"></div></div><div class="nc-viewport-stage" hidden></div><div class="nc-viewport-pause" hidden></div><div class="nc-viewport-dialog" hidden></div>';
  document.body.append(root);
  const log: string[] = [];
  const vp: ViewportHandle = {
    root,
    frame: root.querySelector(".nc-viewport-frame") as HTMLElement,
    page: root.querySelector(".nc-viewport-page") as HTMLElement,
    focus: () => void log.push("focus"),
    chord: (k) => void log.push(`chord:${k}`),
    paste: async () => void log.push("paste"),
    toLocal: (x, y) => ({ x: x + 100, y: y + 200 }),
    dispose: () => root.remove(),
  };
  const q = (sel: string) => root.querySelector(sel) as HTMLElement;
  return { vp, log, q, root };
}

function setup(status?: BrowserStatus, replies = {}) {
  const f = fakeCtx({ replies: { ...(status ? { status } : {}), ...replies } });
  const v = fakeVp();
  const off = mountOverlays(v.vp, f.ctx, { ask: { file: async () => undefined } });
  return { ...f, ...v, off };
}

const click = (el: Element | null | undefined): void => void el?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
const menuItems = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".br-menu .nc-menu-item")];

describe("dialogs", () => {
  test("a dialog of a background tab stays hidden until its tab is active", async () => {
    const h = setup();
    h.push({ type: "tabs", tabs: [tabInfo("a"), tabInfo("b", true)], active: "a" });
    h.push({ type: "dialog", tab: "b", kind: "alert", message: "Hello" });
    expect(h.q(".nc-viewport-dialog").hidden).toBe(true);
    h.push({ type: "tabs", tabs: [tabInfo("a"), tabInfo("b", true)], active: "b" });
    expect(h.q(".nc-viewport-dialog").hidden).toBe(false);
    expect(h.q(".nc-viewport-dialog").textContent).toContain("Hello");
    expect(h.vp.frame.inert).toBe(true);
    h.push({ type: "tabs", tabs: [tabInfo("a"), tabInfo("b", true)], active: "a" });
    expect(h.q(".nc-viewport-dialog").hidden).toBe(true);
    expect(h.vp.frame.inert).toBe(false);
    h.off();
  });

  test("OK answers through the store and focuses the viewport", () => {
    const h = setup();
    h.push({ type: "tabs", tabs: [tabInfo("a", true)], active: "a" });
    h.push({ type: "dialog", tab: "a", kind: "confirm", message: "Sure?" });
    click(h.q('[data-a="ok"]'));
    expect(h.stream.sent).toContainEqual({ type: "dialogAnswer", tab: "a", accept: true });
    expect(h.log).toContain("focus");
    expect(h.q(".nc-viewport-dialog").hidden).toBe(true);
    h.off();
  });

  test("Esc cancels a confirm and accepts an alert", () => {
    const esc = (el: Element): void => void el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const c = setup();
    c.push({ type: "tabs", tabs: [tabInfo("a", true)], active: "a" });
    c.push({ type: "dialog", tab: "a", kind: "confirm", message: "Sure?" });
    esc(c.q('[data-a="ok"]'));
    expect(c.stream.sent).toContainEqual({ type: "dialogAnswer", tab: "a", accept: false });
    c.off();
    const a = setup();
    a.push({ type: "tabs", tabs: [tabInfo("a", true)], active: "a" });
    a.push({ type: "dialog", tab: "a", kind: "alert", message: "Hi" });
    esc(a.q('[data-a="ok"]'));
    expect(a.stream.sent).toContainEqual({ type: "dialogAnswer", tab: "a", accept: true });
    a.off();
  });

  test("prompt sends the typed text", () => {
    const h = setup();
    h.push({ type: "tabs", tabs: [tabInfo("a", true)], active: "a" });
    h.push({ type: "dialog", tab: "a", kind: "prompt", message: "Name?", defaultPrompt: "x" });
    (h.q("[data-text]") as HTMLInputElement).value = "typed";
    click(h.q('[data-a="ok"]'));
    expect(h.stream.sent).toContainEqual({ type: "dialogAnswer", tab: "a", accept: true, text: "typed" });
    h.off();
  });
});

describe("select and context menu", () => {
  test("select opens a menu and the choice sends selectChoice", () => {
    const h = setup();
    h.push({ type: "tabs", tabs: [tabInfo("a")], active: "a" });
    h.push({
      type: "select",
      tab: "a",
      id: "s1",
      options: [
        { value: "1", label: "One", selected: true, disabled: false },
        { value: "2", label: "Two", selected: false, disabled: false },
      ],
    });
    const items = menuItems();
    expect(items.map((i) => i.textContent)).toEqual(["One", "Two"]);
    click(items[1]);
    expect(h.stream.sent).toContainEqual({ type: "selectChoice", id: "s1", value: "2" });
    expect(menuItems()).toHaveLength(0);
    h.off();
  });

  test("contextmenu items use chords and paste", async () => {
    const h = setup();
    h.push({ type: "tabs", tabs: [tabInfo("a")], active: "a" });
    h.push({ type: "contextmenu", tab: "a", x: 5, y: 6, info: null });
    expect(menuItems().map((i) => i.querySelector("span")?.textContent)).toEqual(["Cut", "Copy", "Paste", "Select all"]);
    click(menuItems()[1]);
    expect(h.log).toContain("chord:c");
    h.push({ type: "contextmenu", tab: "a", x: 5, y: 6, info: null });
    click(menuItems()[2]);
    expect(h.log).toContain("paste");
    h.push({ type: "contextmenu", tab: "a", x: 5, y: 6, info: null });
    click(menuItems()[3]);
    expect(h.log).toContain("chord:a");
    h.off();
  });

  test("dispose closes open menus", () => {
    const h = setup();
    h.push({ type: "tabs", tabs: [tabInfo("a")], active: "a" });
    h.push({ type: "contextmenu", tab: "a", x: 1, y: 1, info: null });
    expect(menuItems().length).toBeGreaterThan(0);
    h.off();
    expect(menuItems()).toHaveLength(0);
  });
});

describe("file chooser", () => {
  test("the picked path is answered", async () => {
    const f = fakeCtx();
    const v = fakeVp();
    const off = mountOverlays(v.vp, f.ctx, { ask: { file: async () => "C:/x/a.txt" } });
    f.push({ type: "fileChooser", tab: "a", id: "f1", multiple: false });
    await tick();
    expect(f.calls.find((c) => c.name === "fileChooser.answer")?.input).toEqual({ tab: "a", id: "f1", paths: ["C:/x/a.txt"] });
    off();
  });

  test("cancel answers an empty list", async () => {
    const h = setup();
    h.push({ type: "fileChooser", tab: "a", id: "f1", multiple: false });
    await tick();
    expect(h.calls.find((c) => c.name === "fileChooser.answer")?.input).toEqual({ tab: "a", id: "f1", paths: [] });
    h.off();
  });
});

describe("paused bar", () => {
  test("shows for the active tab and Resume calls debugger.resume", async () => {
    const h = setup();
    h.push({ type: "tabs", tabs: [tabInfo("a")], active: "a" });
    expect(h.q(".nc-viewport-pause").hidden).toBe(true);
    h.push({ type: "paused", tab: "a", paused: true });
    expect(h.q(".nc-viewport-pause").hidden).toBe(false);
    expect(h.q(".nc-viewport-pause").textContent).toContain("Paused at a breakpoint");
    click(h.q(".nc-viewport-pause button"));
    await tick();
    expect(h.calls.find((c) => c.name === "debugger.resume")?.input).toEqual({ tab: "a" });
    h.push({ type: "paused", tab: "a", paused: false });
    expect(h.q(".nc-viewport-pause").hidden).toBe(true);
    h.off();
  });
});

describe("messages", () => {
  test("downloads and server messages", () => {
    const h = setup();
    h.push({ type: "download", path: "C:\\Downloads\\a.zip", state: "done" });
    h.push({ type: "download", path: "/d/b.zip", state: "failed" });
    h.push({ type: "notice", text: "Downloading c.zip" });
    h.push({ type: "error", message: "Boom" });
    expect(h.notices).toEqual(["Downloaded a.zip", "Downloading c.zip"]);
    expect(h.errors).toEqual(["Download failed: b.zip", "Boom"]);
    h.off();
  });
});

describe("stage", () => {
  test("starting shows a spinner", async () => {
    const h = setup({ state: "starting" });
    await tick();
    const stage = h.q(".nc-viewport-stage");
    expect(stage.hidden).toBe(false);
    expect(stage.textContent).toContain("Starting the browser...");
    expect(stage.querySelector(".nc-spin")).not.toBeNull();
    h.off();
  });

  test("running hides the stage", async () => {
    const h = setup({ state: "running" });
    await tick();
    expect(h.q(".nc-viewport-stage").hidden).toBe(true);
    h.off();
  });

  test("failed shows the server text and Retry refreshes the status", async () => {
    const h = setup({ state: "failed", error: "The browser profile is in use by another Kedalion; close it and retry." });
    await tick();
    const stage = h.q(".nc-viewport-stage");
    expect(stage.textContent).toContain("in use by another Kedalion");
    const before = h.calls.filter((c) => c.name === "status").length;
    click(stage.querySelector("[data-retry]"));
    await tick();
    expect(h.calls.filter((c) => c.name === "status").length).toBe(before + 1);
    h.off();
  });

  test("no browser found adds the hint", async () => {
    const h = setup({ state: "failed", error: "No Edge or Chrome browser found" });
    await tick();
    const stage = h.q(".nc-viewport-stage");
    expect(stage.textContent).toContain("No Edge or Chrome browser found");
    expect(stage.textContent).toContain("Settings > Browser");
    h.off();
  });
});
