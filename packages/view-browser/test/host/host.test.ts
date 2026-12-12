import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { commands } from "../../../ui/src/core/registry";
import { go, route } from "../../../ui/src/core/router";
import { useDom } from "../../../ui/test/dom";
import { loadElements } from "../elements";
import { fakeCtx, tick, type FakeCtx } from "../state/fakes";

useDom();

type G = Record<string, unknown>;
const g = globalThis as unknown as G;

let mountBrowser: typeof import("../../src/host/view").mountBrowser;

beforeAll(async () => {
  await loadElements();
  ({ mountBrowser } = await import("../../src/host/view"));
});

function tab(id: string, url = `https://${id}.test/`): BrowserTabInfo {
  return {
    id,
    targetId: `t-${id}`,
    url,
    title: id,
    loading: false,
    canGoBack: true,
    canGoForward: true,
    owner: "user",
    openedBy: "user",
    openedAt: 0,
    lastUsedAt: 0,
    pinned: null,
  };
}

let host: HTMLElement;
let f: FakeCtx;
let dispose: (() => void) | undefined;

beforeEach(() => {
  g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
  g.cancelAnimationFrame = (id: number) => clearTimeout(id);
  g.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  HTMLCanvasElement.prototype.getContext = (() => ({ drawImage() {} })) as never;
  host = document.createElement("div");
  document.body.append(host);
  go("browser");
  f = fakeCtx();
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  delete g.ResizeObserver;
});

const mount = (): void => {
  dispose = mountBrowser(host, { ctx: f.ctx });
};
const fav = (): HTMLElement => host.querySelector(".br-fav") as HTMLElement;
const names = (): string[] => f.calls.map((c) => c.name);
const command = (id: string) => commands.get().find((c) => c.id === `browser.${id}`)!;

describe("composition", () => {
  test("the root is link-scoped and holds strip, toolbar, viewport and favorites", () => {
    mount();
    const root = host.querySelector(".br-fill") as HTMLElement;
    expect(root.getAttribute("data-link-scope")).toBe("view:browser");
    expect(root.querySelector(".br-strip")).not.toBeNull();
    expect(root.querySelector(".br-toolbar")).not.toBeNull();
    expect(root.querySelector(".nc-viewport")).not.toBeNull();
    expect(root.querySelector(".nc-viewport .br-fav")).not.toBeNull();
    expect(root.querySelector(".nc-top-end")).not.toBeNull();
    expect(root.querySelector(".nc-viewport")!.id).toBe("br-viewport-panel");
  });

  test("unmount removes the view and its commands", () => {
    mount();
    expect(command("reload")).toBeDefined();
    dispose!();
    dispose = undefined;
    expect(host.querySelector(".br-fill")).toBeNull();
    expect(command("reload")).toBeUndefined();
  });

  test("the plus button opens a blank tab", async () => {
    mount();
    host.querySelector(".br-strip")!.dispatchEvent(new window.CustomEvent("br-newtab", { bubbles: true }));
    await tick();
    expect(f.calls.find((c) => c.name === "tabs.open")?.input).toEqual({ url: "", activate: true });
  });
});

describe("favorites overlay", () => {
  test("shown with no tab or an about:blank tab, hidden on a page", () => {
    mount();
    expect(fav().hidden).toBe(false);
    f.push({ type: "tabs", tabs: [tab("a")], active: "a" });
    expect(fav().hidden).toBe(true);
    f.push({ type: "tabs", tabs: [tab("a", "about:blank")], active: "a" });
    expect(fav().hidden).toBe(false);
    f.push({ type: "tabs", tabs: [], active: undefined });
    expect(fav().hidden).toBe(false);
  });
});

describe("url param", () => {
  test("opens a user tab once and is cleared", async () => {
    go("browser", { url: "https://x.test/a" });
    mount();
    await tick();
    const opens = f.calls.filter((c) => c.name === "tabs.open");
    expect(opens.length).toBe(1);
    expect(opens[0]!.input).toEqual({ url: "https://x.test/a", activate: true });
    expect(route.get().params.get("url")).toBeNull();
    expect(route.get().view).toBe("browser");
    dispose!();
    f = fakeCtx();
    mount();
    await tick();
    expect(names()).not.toContain("tabs.open");
  });

  test("a later url param opens another tab", async () => {
    mount();
    go("browser", { url: "https://y.test/" });
    await tick();
    expect(f.calls.filter((c) => c.name === "tabs.open").map((c) => c.input)).toEqual([{ url: "https://y.test/", activate: true }]);
    expect(route.get().params.get("url")).toBeNull();
  });
});

describe("commands", () => {
  test("ids, default keys and input handling", () => {
    mount();
    const keys: Record<string, string[]> = {
      focusUrl: ["Ctrl+L"],
      newTab: ["Ctrl+T"],
      closeTab: ["Ctrl+W"],
      nextTab: ["Ctrl+Tab"],
      prevTab: ["Ctrl+Shift+Tab"],
      reload: ["F5", "Ctrl+R"],
      devtools: ["F12"],
      back: ["Alt+ArrowLeft"],
      forward: ["Alt+ArrowRight"],
    };
    for (const [id, k] of Object.entries(keys)) {
      const c = command(id) as ReturnType<typeof command> & { inInput?: boolean };
      expect(c.scope).toBe("browser");
      expect(c.keys).toEqual(k);
      expect(c.inInput).toBe(true);
    }
  });

  test("they act on the active tab; devtools does nothing", async () => {
    mount();
    f.push({ type: "tabs", tabs: [tab("a"), tab("b")], active: "a" });
    await command("reload").run();
    await command("back").run();
    await command("forward").run();
    await command("closeTab").run();
    await command("nextTab").run();
    const navs = f.calls.filter((c) => c.name === "tabs.navigate").map((c) => c.input);
    expect(navs).toEqual([
      { id: "a", action: "reload" },
      { id: "a", action: "back" },
      { id: "a", action: "forward" },
    ]);
    expect(f.calls.find((c) => c.name === "tabs.close")?.input).toEqual({ id: "a" });
    expect(f.calls.some((c) => c.name === "tabs.activate")).toBe(true);
    const before = f.calls.length;
    await command("devtools").run();
    expect(f.calls.length).toBe(before);
  });

  test("focusUrl focuses the address box", () => {
    mount();
    command("focusUrl").run();
    expect(document.activeElement?.classList.contains("nc-address-input")).toBe(true);
  });
});
