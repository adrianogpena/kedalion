import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { BrowserTabInfo, ServerMsg } from "@kedalion/contract/browser-protocol";
import { settingsPages, views } from "../../../ui/src/core/registry";
import { go } from "../../../ui/src/core/router";
import { provide } from "../../../ui/src/core/services";
import { fakeFetch, json, restoreFetch, waitFor, type Call } from "../../../ui/test/core/fakes";
import { useDom } from "../../../ui/test/dom";

useDom();

type G = Record<string, unknown>;
const g = globalThis as unknown as G;

class BinSocket {
  static instances: BinSocket[] = [];
  url: string;
  binaryType = "blob";
  sent: Record<string, unknown>[] = [];
  closed = false;
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    BinSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
  }
  open(): void {
    this.onopen?.();
  }
  text(msg: ServerMsg): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  frame(seq: number, jpeg: number[]): void {
    const buf = new Uint8Array(4 + jpeg.length);
    new DataView(buf.buffer).setUint32(0, seq, false);
    buf.set(jpeg, 4);
    this.onmessage?.({ data: buf.buffer });
  }
  drop(): void {
    this.onclose?.();
  }
}

function tab(id: string, extra: Partial<BrowserTabInfo> = {}): BrowserTabInfo {
  return {
    id,
    targetId: `t-${id}`,
    url: `https://${id}.test/`,
    title: id,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    owner: "user",
    openedBy: "user",
    openedAt: 0,
    lastUsedAt: 0,
    pinned: null,
    ...extra,
  };
}

const realWebSocket = globalThis.WebSocket;
const last = (): BinSocket => BinSocket.instances[BinSocket.instances.length - 1]!;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let calls: Call[] = [];
let host: HTMLElement;
let unmount: (() => void) | undefined;
let off: () => void = () => {};
let drawn = 0;
let rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0 };
const paths = (): string[] => calls.map((c) => c.path.replace("/api/browser.", ""));
const callsOf = (name: string): unknown[] => calls.filter((c) => c.path === `/api/browser.${name}`).map((c) => c.body);
const q = <T extends Element = HTMLElement>(sel: string): T => host.querySelector(sel) as T;
const fav = (): HTMLElement => q(".br-fav");
const dialogHost = (): HTMLElement => q(".nc-viewport-dialog");
const tabEl = (id: string): HTMLElement => q(`[data-id="${id}"]`);

const listeners: Array<{ t: EventTarget; type: string; fn: unknown }> = [];
const wrapped: Array<() => void> = [];
function trackListeners(t: EventTarget): void {
  const add = t.addEventListener.bind(t);
  const remove = t.removeEventListener.bind(t);
  t.addEventListener = ((type: string, fn: unknown, opts?: unknown) => {
    if (!listeners.some((l) => l.t === t && l.type === type && l.fn === fn)) listeners.push({ t, type, fn });
    (add as (a: string, b: unknown, c?: unknown) => void)(type, fn, opts);
  }) as never;
  t.removeEventListener = ((type: string, fn: unknown, opts?: unknown) => {
    const i = listeners.findIndex((l) => l.t === t && l.type === type && l.fn === fn);
    if (i >= 0) listeners.splice(i, 1);
    (remove as (a: string, b: unknown, c?: unknown) => void)(type, fn, opts);
  }) as never;
  wrapped.push(() => {
    t.addEventListener = add as never;
    t.removeEventListener = remove as never;
  });
}

beforeAll(async () => {
  const stamp = Date.now();
  for (const file of ["favorites-list", "address-bar", "tab-strip", "popover-menu", "browser-viewport-frame"]) await import(`../../../nocturne/src/${file}.js?w=${stamp}`);
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  g.IntersectionObserver = g.ResizeObserver;
  g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
  g.cancelAnimationFrame = (id: number) => clearTimeout(id);
  g.createImageBitmap = async () => ({ width: 8, height: 6, close() {} });
  HTMLCanvasElement.prototype.getContext = (() => ({ drawImage: () => void drawn++ })) as never;
  HTMLElement.prototype.getBoundingClientRect = () => rect as DOMRect;
  Object.defineProperty(globalThis, "WebSocket", { value: BinSocket, configurable: true, writable: true });
  provide("notify", { toast: () => {}, notice: () => {}, errorBar: () => {} });
  provide("ask", { confirm: async () => ({ ok: true }), file: async () => undefined });
  fakeFetch((call) => {
    calls.push(call);
    switch (call.path) {
      case "/api/browser.stream.ticket":
        return json(200, { ticket: "tk" });
      case "/api/browser.status":
        return json(200, { state: "running", capabilities: { channel: "chrome", devtoolsFrontend: true, trace: true } });
      case "/api/browser.favorites.get":
        return json(200, { favorites: [] });
      case "/api/config.get":
        return json(200, { config: {} });
      case "/api/ui.state.get":
        return json(200, { state: {} });
      default:
        return json(200, { ok: true });
    }
  });
  trackListeners(window);
  trackListeners(document);
});

afterAll(() => {
  restoreFetch();
  Object.defineProperty(globalThis, "WebSocket", { value: realWebSocket, configurable: true, writable: true });
  for (const un of wrapped) un();
  delete g.ResizeObserver;
  delete g.IntersectionObserver;
});

beforeEach(() => {
  calls = [];
  drawn = 0;
  BinSocket.instances = [];
  go("browser");
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  unmount?.();
  unmount = undefined;
  off();
  off = () => {};
  host.remove();
});

async function boot(tabs: BrowserTabInfo[] = [tab("a"), tab("b")], active: string | undefined = "a"): Promise<BinSocket> {
  off = (await import("../../src/index")).registerBrowserView();
  const def = views.get().find((v) => v.id === "browser")!;
  const before = BinSocket.instances.length;
  unmount = def.mount(host);
  await waitFor(() => BinSocket.instances.length > before);
  const s = last();
  s.open();
  s.text({ type: "tabs", tabs, active });
  await tick();
  return s;
}

test("the view registers, boots with two tabs and draws a frame", async () => {
  const s = await boot();
  const def = views.get().find((v) => v.id === "browser");
  expect(def?.icon).toBe("globe");
  expect(settingsPages.get()).toBeDefined();
  expect(s.url).toContain("/api/browser/stream?t=tk");
  expect(s.binaryType).toBe("arraybuffer");
  expect(paths()).toContain("stream.ticket");
  await waitFor(() => paths().includes("status") && paths().includes("favorites.get"));
  expect(host.querySelectorAll(".nc-tab").length).toBe(2);
  expect(tabEl("a").getAttribute("aria-selected")).toBe("true");
  expect(fav().hidden).toBe(true);
  expect(s.sent.some((m) => m.type === "viewport")).toBe(true);
  expect(s.sent.some((m) => m.type === "visible")).toBe(true);

  s.frame(1, [0xff, 0xd8, 0xff, 0xd9]);
  await waitFor(() => drawn > 0);
  expect(q<HTMLCanvasElement>("canvas").width).toBe(8);
});

test("typing an address navigates the active tab with the raw text", async () => {
  await boot();
  q("nc-address").dispatchEvent(new CustomEvent("nc-navigate", { detail: { url: "cats", text: "cats" }, bubbles: true }));
  await waitFor(() => callsOf("tabs.navigate").length > 0);
  expect(callsOf("tabs.navigate")).toEqual([{ id: "a", url: "cats" }]);
});

test("a click and a key reach the socket as input", async () => {
  const s = await boot();
  const canvas = q<HTMLCanvasElement>("canvas");
  canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 20, detail: 1 }));
  canvas.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 20, detail: 1 }));
  const inputs = (): Array<{ type: string; action?: string; key?: string }> => s.sent.filter((m) => m.type === "input").map((m) => m.event as never);
  expect(inputs().filter((e) => e.type === "mouse").map((e) => e.action)).toEqual(["down", "up"]);
  q(".br-ime").dispatchEvent(new KeyboardEvent("keydown", { key: "x", code: "KeyX", bubbles: true, cancelable: true }));
  expect(inputs().some((e) => e.type === "key" && e.action === "down" && e.key === "x")).toBe(true);
});

test("a dialog on a background tab marks the tab, shows after activation and is answered", async () => {
  const s = await boot();
  s.text({ type: "dialog", tab: "b", kind: "confirm", message: "Leave?" });
  s.text({ type: "tabs", tabs: [tab("a"), tab("b", { dialog: true })], active: "a" });
  await tick();
  expect(tabEl("b").hasAttribute("data-attention")).toBe(true);
  expect(dialogHost().hidden).toBe(true);

  s.text({ type: "tabs", tabs: [tab("a"), tab("b", { dialog: true })], active: "b" });
  await tick();
  expect(dialogHost().hidden).toBe(false);
  expect(dialogHost().textContent).toContain("Leave?");
  expect(tabEl("b").hasAttribute("data-attention")).toBe(false);

  q('[data-a="ok"]').click();
  expect(s.sent).toContainEqual({ type: "dialogAnswer", tab: "b", accept: true });
  expect(dialogHost().hidden).toBe(true);
});

test("closing the last tab shows Favorites", async () => {
  const s = await boot([tab("a")], "a");
  expect(fav().hidden).toBe(true);
  (tabEl("a").querySelector("[data-close]") as HTMLElement).click();
  await waitFor(() => callsOf("tabs.close").length > 0);
  expect(callsOf("tabs.close")).toEqual([{ id: "a" }]);
  s.text({ type: "tabs", tabs: [], active: undefined });
  await tick();
  expect(fav().hidden).toBe(false);
});

test("a socket drop shows disconnected and the reconnect re-sends viewport and visible", async () => {
  const s = await boot();
  const status = q(".br-streamstat");
  expect(status.hidden).toBe(true);
  s.drop();
  await tick();
  expect(status.hidden).toBe(false);
  expect(status.textContent).not.toBe("");
  await waitFor(() => BinSocket.instances.length > 1, 3000);
  const r = last();
  expect(r).not.toBe(s);
  r.open();
  expect(r.sent.some((m) => m.type === "viewport")).toBe(true);
  expect(r.sent.some((m) => m.type === "visible")).toBe(true);
  expect(status.hidden).toBe(true);
  expect(paths().filter((p) => p === "stream.ticket").length).toBe(2);
});

test("a url route param opens exactly one tab", async () => {
  go("browser", { url: "https://x.test/a" });
  await boot([], undefined);
  await waitFor(() => callsOf("tabs.open").length > 0);
  await tick();
  expect(callsOf("tabs.open")).toEqual([{ url: "https://x.test/a", activate: true }]);
});

test("dispose leaves no listener, timer or socket", async () => {
  const warm = await boot();
  warm.drop();
  unmount?.();
  unmount = undefined;
  off();
  off = () => {};
  const baseline = listeners.length;
  BinSocket.instances = [];

  const s = await boot();
  expect(listeners.length).toBeGreaterThan(baseline);
  s.drop();
  await tick();
  const tickets = paths().filter((p) => p === "stream.ticket").length;
  unmount?.();
  unmount = undefined;
  off();
  off = () => {};
  expect(listeners.length).toBe(baseline);
  expect(host.querySelector(".br-fill")).toBeNull();
  const count = BinSocket.instances.length;
  await sleep(1300);
  expect(BinSocket.instances.length).toBe(count);
  expect(paths().filter((p) => p === "stream.ticket").length).toBe(tickets);

  const live = await boot();
  unmount?.();
  unmount = undefined;
  expect(live.closed).toBe(true);
});
