import { afterAll, afterEach, beforeAll, beforeEach } from "bun:test";
import type { BrowserTabInfo, ServerMsg } from "@kedalion/contract/browser-protocol";
import { views } from "../../../ui/src/core/registry";
import { go } from "../../../ui/src/core/router";
import { provide } from "../../../ui/src/core/services";
import { fakeFetch, json, restoreFetch, waitFor, type Call } from "../../../ui/test/core/fakes";
import { useDom } from "../../../ui/test/dom";
import type { BrowserSettingsDeps } from "../../src/settings/deps";
import { loadElements } from "../elements";

type G = Record<string, unknown>;
const g = globalThis as unknown as G;

export class BinSocket {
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

export function tab(id: string, extra: Partial<BrowserTabInfo> = {}): BrowserTabInfo {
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

export const last = (): BinSocket => BinSocket.instances[BinSocket.instances.length - 1]!;
export const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export let calls: Call[] = [];
export let host: HTMLElement;
export let drawn = 0;
export const listeners: Array<{ t: EventTarget; type: string; fn: unknown }> = [];

let unmount: (() => void) | undefined;
let off: () => void = () => {};

export function release(): void {
  unmount?.();
  unmount = undefined;
  off();
  off = () => {};
}

export const paths = (): string[] => calls.map((c) => c.path.replace("/api/browser.", ""));
export const callsOf = (name: string): unknown[] => calls.filter((c) => c.path === `/api/browser.${name}`).map((c) => c.body);
export const q = <T extends Element = HTMLElement>(sel: string): T => host.querySelector(sel) as T;

const DEFAULTS: Record<string, unknown> = {
  "/api/browser.stream.ticket": { ticket: "tk" },
  "/api/browser.status": { state: "running", capabilities: { channel: "chrome", devtoolsFrontend: true, trace: true } },
  "/api/browser.favorites.get": { favorites: [] },
  "/api/config.get": { config: {} },
  "/api/config.schema": { groups: [] },
  "/api/ui.state.get": { state: {} },
};

/** Per test: replies by request path that win over the defaults. Reset after each test. */
export const replies: Record<string, unknown> = {};

const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0 };
const realWebSocket = globalThis.WebSocket;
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

/** DOM, stubbed browser globals, fake socket and fetch for the calling test file. */
export function installHarness(): void {
  useDom();

  beforeAll(async () => {
    await loadElements();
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
      return json(200, replies[call.path] ?? DEFAULTS[call.path] ?? { ok: true });
    });
    trackListeners(window);
    trackListeners(document);
    trackListeners(globalThis as unknown as EventTarget);
  });

  afterAll(() => {
    restoreFetch();
    Object.defineProperty(globalThis, "WebSocket", { value: realWebSocket, configurable: true, writable: true });
    for (const un of wrapped.splice(0)) un();
    listeners.length = 0;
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
    release();
    host.remove();
    for (const key of Object.keys(replies)) delete replies[key];
  });
}

export async function boot(tabs: BrowserTabInfo[] = [tab("a"), tab("b")], active: string | undefined = "a", opts?: BrowserSettingsDeps): Promise<BinSocket> {
  off = (await import("../../src/index")).registerBrowserView(opts);
  const def = views.get().find((v) => v.id === "browser")!;
  const before = BinSocket.instances.length;
  unmount = def.mount(host);
  await waitFor(() => BinSocket.instances.length > before, 5000);
  const s = last();
  s.open();
  s.text({ type: "tabs", tabs, active });
  await tick();
  return s;
}
