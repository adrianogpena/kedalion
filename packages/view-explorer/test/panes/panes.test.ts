import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { navigate, setDirty } from "../../src/model/layout";
import type { Panes, PanesOptions } from "../../src/panes";
import { createWorkspace } from "../../src/state/workspace";
import type { ExplorerState, Route, Tab } from "../../src/types";

useDom();

let mountPanes: typeof import("../../src/panes").mountPanes;
beforeAll(async () => {
  await import("../../../nocturne/src/split-panes.js?w=explorer-panes" as string);
  ({ mountPanes } = await import("../../src/panes"));
});

let panes: Panes | undefined;
afterEach(() => {
  panes?.destroy();
  panes = undefined;
  document.body.replaceChildren();
});

const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const settle = () => new Promise((r) => setTimeout(r, 0));

function setup(opts: Partial<PanesOptions> & { keeps?: boolean; settings?: Record<string, unknown> } = {}) {
  const log: string[] = [];
  const blurred: (string | undefined)[] = [];
  const buffers = { of: () => undefined, holders: () => [], release: () => {}, recovered: signal([]), onSavedAs: () => () => {}, blurred: (id?: string) => void blurred.push(id) };
  const deps = { setting: (key: string) => opts.settings?.[key] };
  const projects = { list: signal([{ id: "p", name: "Proj", path: "C:/p", position: 0 }]) };
  const workspace = createWorkspace(deps as never, { buffers: buffers as never, projects: projects as never });
  const nameOf = (tab: Tab<Route>) => (tab.route.kind === "file" ? tab.route.path : tab.route.kind);
  const host = document.createElement("div");
  document.body.append(host);
  panes = mountPanes(host, { deps, buffers, projects, workspace } as unknown as ExplorerState, {
    content(tab, el) {
      let name = nameOf(tab);
      log.push(`open ${name}`);
      el.innerHTML = `<input data-view="${name}">`;
      const input = el.querySelector("input")!;
      return {
        focus: () => input.focus(),
        update(next) {
          if (!opts.keeps) return false;
          input.dataset.view = name = nameOf(next);
          return true;
        },
        shown: (visible) => void log.push(`${visible ? "show" : "hide"} ${name}`),
        destroy: () => void log.push(`close ${name}`),
      };
    },
    files: { copyPath: async () => {}, openInBrowser: async () => {} },
    reveal: () => {},
    ...opts,
  });
  const open = (path: string, o?: { preview?: boolean; side?: boolean }) => workspace.openFile({ project: "p", path }, o);
  const tab = (id: string) => document.querySelector<HTMLElement>(`[role="tab"][data-id="${id}"]`)!;
  const view = (name: string) => document.querySelector<HTMLElement>(`[data-view="${name}"]`)!;
  return { log, blurred, workspace, open, tab, view, paneOf: (id: string) => tab(id).closest<HTMLElement>(".ex-pane")! };
}

const fire = (el: Element, type: string, init: MouseEventInit = {}) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
const press = (el: Element, key: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

describe("tab strip", () => {
  test("draws preview, dirty, title and Git colour from the store", () => {
    const tone = signal<"warn" | undefined>(undefined);
    const s = setup({ gitTone: () => tone.get() });
    const id = s.open("src/a.ts", { preview: true });
    expect(s.tab(id).hasAttribute("data-preview")).toBe(true);
    expect(s.tab(id).title).toBe("Proj/src/a.ts");
    tone.set("warn");
    expect(s.tab(id).dataset.git).toBe("warn");
    s.workspace.layout.set(setDirty(s.workspace.layout.get(), id, true));
    expect(s.tab(id).hasAttribute("data-preview")).toBe(false);
    expect(s.tab(id).querySelector(".nc-tab-dirty")).not.toBeNull();
    expect(s.tab(id).title).toBe("Proj/src/a.ts");
  });

  test("no Git colour while the decorations are off", () => {
    const s = setup({ gitTone: () => "ok", settings: { "explorer.gitDecorations": false } });
    expect(s.tab(s.open("a.ts")).dataset.git).toBeUndefined();
  });

  test("click selects, double-click pins, the cross closes", async () => {
    const s = setup();
    const a = s.open("a.ts");
    const b = s.open("b.ts", { preview: true });
    fire(s.tab(b), "dblclick");
    expect(s.tab(b).hasAttribute("data-preview")).toBe(false);
    fire(s.tab(a), "click", { detail: 1 });
    expect(s.tab(a).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(s.view("a.ts"));
    fire(s.tab(a).querySelector("[data-close]")!, "click", { detail: 1 });
    await settle();
    expect(s.tab(a)).toBeNull();
    expect(s.tab(b).getAttribute("aria-selected")).toBe("true");
  });

  test("arrows select and keep the focus in the strip, also after Delete", async () => {
    const s = setup();
    const a = s.open("a.ts");
    const b = s.open("b.ts");
    s.tab(b).focus();
    press(s.tab(b), "ArrowLeft");
    expect(s.tab(a).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(s.tab(a));
    press(s.tab(a), "Delete");
    await settle();
    expect(document.activeElement).toBe(s.tab(b));
  });

  test("the plus adds an untitled tab even beside an untouched one", () => {
    setup();
    fire(document.querySelector('[data-act="new"]')!, "click");
    expect($$('[role="tab"]').map((t) => t.querySelector(".nc-tab-name")!.textContent)).toEqual(["Untitled", "Untitled"]);
  });

  test("the context menu closes the other tabs", async () => {
    const s = setup();
    const a = s.open("a.ts");
    s.open("b.ts");
    fire(s.tab(a), "contextmenu");
    $$(".nc-menu-item").find((i) => i.textContent === "Close others")!.click();
    await settle();
    expect($$('[role="tab"]')).toEqual([s.tab(a)]);
  });
});

describe("views", () => {
  test("are made on first show, kept hidden, and destroyed on close", async () => {
    const s = setup();
    const a = s.open("a.ts");
    const b = s.open("b.ts");
    const view = s.view("a.ts");
    expect(view.closest<HTMLElement>(".ex-view")!.hidden).toBe(true);
    panes!.cycle(-1);
    expect(s.view("a.ts")).toBe(view);
    expect(s.log).toEqual(["open untitled", "show untitled", "close untitled", "open a.ts", "show a.ts", "hide a.ts", "open b.ts", "show b.ts", "show a.ts", "hide b.ts"]);
    expect(s.blurred.slice(-2)).toEqual([a, b]);
    await s.workspace.close(b);
    expect(s.log.at(-1)).toBe("close b.ts");
  });

  test("a new route makes the view again unless it takes the route", () => {
    const go = (s: ReturnType<typeof setup>, id: string) => s.workspace.update((l) => navigate<Route>(l, id, { kind: "file", project: "p", path: "c.ts" }));
    const s = setup();
    go(s, s.open("a.ts"));
    expect(s.log.slice(-3)).toEqual(["close a.ts", "open c.ts", "show c.ts"]);
    panes!.destroy();
    const kept = setup({ keeps: true });
    const id = kept.open("a.ts");
    const view = kept.view("a.ts");
    go(kept, id);
    expect(kept.view("c.ts")).toBe(view);
  });

  test("the header follows the active tab", () => {
    const shown: string[] = [];
    const s = setup({ header: () => ({ show: (t) => void shown.push(t.route.kind === "file" ? t.route.path : t.route.kind), destroy: () => void shown.push("destroyed") }) });
    const a = s.open("a.ts");
    s.workspace.layout.set(setDirty(s.workspace.layout.get(), a, true));
    panes!.destroy();
    expect(shown).toEqual(["untitled", "a.ts", "destroyed"]);
  });
});

describe("panes", () => {
  test("nested splits keep the pane elements and their views", () => {
    const s = setup();
    const a = s.open("a.ts");
    const pane = s.paneOf(a);
    const view = s.view("a.ts");
    panes!.split("right");
    panes!.split("down");
    expect($$(".ex-pane")).toHaveLength(3);
    expect($$("nc-split").map((el) => el.dataset.orientation ?? "horizontal")).toEqual(["horizontal", "vertical"]);
    expect(s.paneOf(a)).toBe(pane);
    expect(pane.contains(view)).toBe(true);
    expect($$(".ex-pane[data-focused]")).toHaveLength(1);
    expect(pane.hasAttribute("data-focused")).toBe(false);
  });

  test("the arrow keys on a line resize the split in the store", () => {
    const s = setup();
    s.open("a.ts");
    panes!.split("right");
    const el = document.querySelector<HTMLElement>("nc-split")!;
    Object.defineProperty(el, "clientWidth", { value: 1001 });
    press(el.querySelector(".nc-split-bar")!, "ArrowRight");
    const sizes = () => (s.workspace.layout.get().tree as { sizes: number[] }).sizes;
    expect(sizes()[0]).toBeCloseTo(0.52);
    panes!.resize("right");
    expect(sizes()[0]).toBeCloseTo(0.57);
    expect((el as unknown as { sizes: number[] }).sizes[0]).toBeCloseTo(0.57);
  });

  test("maximize hides the other panes and keeps their views", () => {
    const s = setup();
    s.open("a.ts");
    s.open("b.ts", { side: true });
    panes!.maximize();
    expect(s.view("a.ts").closest<HTMLElement>(".nc-split-pane")!.hidden).toBe(true);
    expect(s.view("b.ts").closest<HTMLElement>(".nc-split-pane")!.hidden).toBe(false);
    expect(s.log.at(-1)).toBe("hide a.ts");
    panes!.maximize();
    expect(s.view("a.ts").closest<HTMLElement>(".nc-split-pane")!.hidden).toBe(false);
    expect(s.log.at(-1)).toBe("show a.ts");
  });

  test("the pointer and the keyboard focus the pane they enter", () => {
    const s = setup();
    const a = s.open("a.ts");
    const b = s.open("b.ts", { side: true });
    s.view("a.ts").focus();
    expect(s.paneOf(a).hasAttribute("data-focused")).toBe(true);
    expect(document.activeElement).toBe(s.view("a.ts"));
    panes!.focusPane("right");
    expect(s.paneOf(b).hasAttribute("data-focused")).toBe(true);
    expect(document.activeElement).toBe(s.view("b.ts"));
    expect(s.blurred.slice(-2)).toEqual([b, a]);
  });

  test("dragging the last tab into another strip removes its pane and keeps the view", () => {
    const s = setup();
    const a = s.open("a.ts");
    const b = s.open("b.ts", { side: true });
    const view = s.view("a.ts");
    const strip = (id: string) => s.tab(id).closest<HTMLElement>(".nc-tabstrip")!;
    const place = (el: HTMLElement, left: number, width: number) => (el.getBoundingClientRect = () => new DOMRect(left, 0, width, 30));
    place(strip(a), 0, 400);
    place(strip(b), 400, 400);
    place(s.tab(b), 400, 100);
    const pointer = (target: EventTarget, type: string, clientX: number) =>
      target.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, clientX, clientY: 10, bubbles: true, cancelable: true }));
    pointer(s.tab(a), "pointerdown", 10);
    pointer(window, "pointermove", 480);
    expect(s.tab(b).dataset.dropat).toBe("after");
    pointer(window, "pointerup", 480);
    expect($$('[role="tab"]').map((t) => t.dataset.id)).toEqual([b, a]);
    expect($$(".ex-pane")).toHaveLength(1);
    expect(s.paneOf(a).contains(view)).toBe(true);
    expect(s.log.filter((l) => l === "open a.ts")).toHaveLength(1);
  });
});
