import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { timing } from "../../../ui/src/core/internal";
import type { Signal } from "../../../ui/src/core/signal";
import { fakeFetch, json, restoreFetch } from "../../../ui/test/core/fakes";
import { useDom } from "../../../ui/test/dom";
import { mountDock } from "../../src/devtools/dock";
import type { DevtoolsCtx, MountPane, PaneId } from "../../src/devtools/types";
import { fakeCtx, tick } from "../state/fakes";

useDom();

const ALL: PaneId[] = ["elements", "sources", "console", "network", "cookies", "storage", "rules", "device"];
const debounce = timing.uiStateDebounceMs;
let stored: unknown = null;
let puts: { devtools: Record<string, unknown> }[] = [];
const disposers: (() => void)[] = [];

beforeAll(() => {
  timing.uiStateDebounceMs = 0;
  (globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  fakeFetch((call) => {
    if (call.path === "/api/ui.state.get") return json(200, { value: stored });
    puts.push((call.body as { value: { devtools: Record<string, unknown> } }).value);
    return json(200, { ok: true });
  });
});

afterAll(() => {
  timing.uiStateDebounceMs = debounce;
  restoreFetch();
});

afterEach(async () => {
  for (const d of disposers.splice(0)) d();
  document.body.replaceChildren();
  await wait();
  stored = null;
  puts = [];
});

const wait = () => new Promise((r) => setTimeout(r, 20));

async function mount(opts: { frontend?: boolean; tab?: boolean; broken?: PaneId } = {}) {
  const fake = fakeCtx({ replies: { status: { state: "running", capabilities: { channel: "chrome", devtoolsFrontend: opts.frontend ?? true, trace: true } } } });
  const mounts: PaneId[] = [];
  const disposed: PaneId[] = [];
  const visible = new Map<PaneId, Signal<boolean>>();
  let dt: DevtoolsCtx | undefined;
  const panes = Object.fromEntries(
    ALL.map((id): [PaneId, MountPane] => [
      id,
      (el, d, v) => {
        if (id === opts.broken) throw new Error("boom");
        dt = d;
        mounts.push(id);
        visible.set(id, v);
        el.textContent = id;
        return () => void disposed.push(id);
      },
    ]),
  );
  const host = document.createElement("div");
  const outside = document.createElement("button");
  document.body.append(host, outside);
  const dock = mountDock(host, fake.ctx, { panes });
  disposers.push(() => {
    dock.dispose();
    fake.ctx.dispose();
  });
  const show = (active: string | undefined) =>fake.push({ type: "tabs", tabs: [{ id: "a" }, { id: "b" }] as BrowserTabInfo[], active });
  if (opts.tab !== false) show("a");
  await wait();

  const section = host.querySelector<HTMLElement>(".nc-dock")!;
  const layout = host.querySelector<HTMLElement>(".nc-dock-host")!;
  const tabs = () => [...section.querySelectorAll<HTMLElement>("[role=tab]")].map((t) => t.id.replace("br-dt-tab-", ""));
  const tabEl = (id: PaneId) => section.querySelector<HTMLElement>(`#br-dt-tab-${id}`)!;
  const selected = () => section.querySelector('[role=tab][aria-selected="true"]')!.id.replace("br-dt-tab-", "");
  const panes_ = () => fake.stream.sent.filter((m) => m.type === "panes");
  return { ...fake, dock, host, outside, section, layout, tabs, tabEl, selected, show, mounts, disposed, visible, dt: () => dt!, panesSent: panes_ };
}

describe("devtools dock", () => {
  test("first use is closed, right, Elements, with the tabs in order", async () => {
    const m = await mount();
    expect(m.dock.open.get()).toBe(false);
    expect(m.section.hidden).toBe(true);
    expect(m.layout.dataset.dock).toBe("right");
    expect(m.tabs()).toEqual(ALL);
    expect(m.selected()).toBe("elements");
    expect(m.mounts).toEqual([]);
    expect(m.dock.work.className).toBe("nc-dock-work");

    m.dock.toggle();
    await wait();
    expect(m.section.hidden).toBe(false);
    expect(m.mounts).toEqual(["elements"]);
    expect(puts.at(-1)!.devtools).toMatchObject({ open: true, tab: "elements" });
    expect(m.panesSent()).toEqual([{ type: "panes", console: true, network: true }]);
  });

  test("restores the stored state and saves side and size", async () => {
    stored = { devtools: { open: true, side: "bottom", width: 600, height: 200, tab: "network" } };
    const m = await mount();
    expect(m.dock.open.get()).toBe(true);
    expect(m.layout.dataset.dock).toBe("bottom");
    expect(m.layout.style.getPropertyValue("--dock-size")).toBe("200px");
    expect(m.mounts).toEqual(["network"]);

    m.section.querySelector<HTMLElement>(".nc-dock-grip")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await wait();
    expect(puts.at(-1)!.devtools).toMatchObject({ side: "bottom", height: 224, width: 600 });

    m.section.querySelector<HTMLButtonElement>('[data-side="right"]')!.click();
    await wait();
    expect(m.layout.dataset.dock).toBe("right");
    expect(m.layout.style.getPropertyValue("--dock-size")).toBe("600px");
    expect(puts.at(-1)!.devtools).toMatchObject({ side: "right" });
  });

  test("leaves Elements and Sources out without the frontend, without saving the fallback", async () => {
    stored = { devtools: { open: true, side: "right", width: 480, height: 320, tab: "sources" } };
    const m = await mount({ frontend: false });
    expect(m.tabs()).toEqual(ALL.slice(2));
    expect(m.selected()).toBe("console");
    expect(m.mounts).toEqual(["console"]);
    expect(puts).toEqual([]);

    m.ctx.store.status.set({ state: "running", capabilities: { channel: "chrome", devtoolsFrontend: true, trace: true } });
    expect(m.tabs()).toEqual(ALL);
    expect(m.selected()).toBe("sources");
    expect(m.mounts).toEqual(["console", "sources"]);

    m.ctx.store.status.set({ state: "stopped" });
    expect(m.tabs()).toEqual(ALL.slice(2));
    expect(m.disposed).toEqual(["sources"]);
  });

  test("hides without a tab and comes back with the next one", async () => {
    stored = { devtools: { open: true, tab: "network" } };
    const m = await mount({ tab: false });
    expect(m.dock.open.get()).toBe(false);
    m.dock.toggle();
    m.show("a");
    await tick();
    expect(m.dock.open.get()).toBe(true);
    m.show(undefined);
    await tick();
    expect(m.section.hidden).toBe(true);
    expect(m.visible.get("network")!.get()).toBe(false);
    m.show("b");
    await tick();
    expect(m.section.hidden).toBe(false);
    expect(m.visible.get("network")!.get()).toBe(true);
    expect(m.mounts).toEqual(["network"]);
  });

  test("mounts panes once, at first show, and signals which is visible", async () => {
    const m = await mount();
    m.dock.toggle();
    m.tabEl("cookies").click();
    m.tabEl("elements").click();
    m.tabEl("cookies").click();
    expect(m.mounts).toEqual(["elements", "cookies"]);
    expect(m.visible.get("cookies")!.get()).toBe(true);
    expect(m.visible.get("elements")!.get()).toBe(false);
    m.dt().show("rules");
    expect(m.selected()).toBe("rules");
    m.dock.toggle();
    expect([...m.visible.values()].some((v) => v.get())).toBe(false);
    expect(m.disposed).toEqual([]);
  });

  test("shows the error count on Console only while open", async () => {
    const m = await mount();
    m.dock.toggle();
    m.push({ type: "console", tab: "a", entry: { id: 1, level: "error", text: "x", ts: 0 } });
    await wait();
    expect(m.tabEl("console").querySelector(".nc-devtools-n")?.textContent).toBe("1");
    m.dock.toggle();
    expect(m.tabEl("console").querySelector(".nc-devtools-n")).toBeNull();
  });

  test("closing returns the focus to where it was", async () => {
    const m = await mount();
    m.outside.focus();
    m.dock.toggle();
    m.tabEl("network").focus();
    m.section.querySelector<HTMLButtonElement>("[data-dock-close]")!.focus();
    m.section.querySelector<HTMLButtonElement>("[data-dock-close]")!.click();
    expect(m.dock.open.get()).toBe(false);
    expect(document.activeElement).toBe(m.outside);
  });

  test("a pane that throws shows an error and the dock keeps working", async () => {
    const m = await mount({ broken: "elements" });
    m.dock.toggle();
    expect(m.section.querySelector("#br-dt-panel-elements")!.textContent).toBe("This panel could not be shown. boom");
    m.tabEl("network").click();
    expect(m.mounts).toEqual(["network"]);
  });

  test("dispose takes the panes and the dock down", async () => {
    const m = await mount();
    m.dock.toggle();
    m.dock.dispose();
    expect(m.disposed).toEqual(["elements"]);
    expect(m.host.children.length).toBe(0);
    expect(m.panesSent().at(-1)).toEqual({ type: "panes", console: false, network: false });
  });
});
