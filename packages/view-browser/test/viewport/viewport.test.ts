import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { registerCommand } from "../../../ui/src/core/registry";
import { useDom } from "../../../ui/test/dom";
import { isAppChord, keyMessage, mountViewport, toPagePoint, wheelMessage } from "../../src/viewport";
import { fakeCtx, tick } from "../state/fakes";

useDom();

type G = Record<string, unknown>;
const g = globalThis as unknown as G;

let rafQueue: Array<() => void> = [];
let bitmaps: Array<{ resolve: (b: Bmp) => void; blob: Blob }> = [];
let resizeCbs: Array<() => void> = [];
let clipboardText = "";
let clipboardRead: () => Promise<string> = async () => "";
const closed: Bmp[] = [];
const drawn: Bmp[] = [];

interface Bmp {
  width: number;
  height: number;
  id: number;
  close(): void;
}
let nextBmp = 0;
const bmp = (): Bmp => {
  const b: Bmp = { width: 4, height: 3, id: ++nextBmp, close: () => void closed.push(b) };
  return b;
};

const rects = { canvas: { left: 10, top: 20, width: 200, height: 100 }, root: { left: 0, top: 0, width: 800, height: 600 } };
let proto: { getBoundingClientRect: () => unknown };
let origRect: () => unknown;

beforeEach(() => {
  proto = HTMLElement.prototype as unknown as { getBoundingClientRect: () => unknown };
  origRect = proto.getBoundingClientRect;
  rafQueue = [];
  bitmaps = [];
  resizeCbs = [];
  closed.length = 0;
  drawn.length = 0;
  clipboardText = "";
  clipboardRead = async () => "";
  g.requestAnimationFrame = (fn: () => void) => rafQueue.push(fn);
  g.cancelAnimationFrame = (id: number) => void (rafQueue[id - 1] = () => {});
  g.createImageBitmap = (blob: Blob) => new Promise<Bmp>((resolve) => bitmaps.push({ resolve, blob }));
  g.ResizeObserver = class {
    constructor(cb: () => void) {
      resizeCbs.push(cb);
    }
    observe() {}
    disconnect() {}
  };
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { readText: () => clipboardRead(), writeText: async (t: string) => void (clipboardText = t) },
  });
  proto.getBoundingClientRect = function (this: HTMLElement) {
    return this.classList.contains("br-canvas") ? rects.canvas : rects.root;
  };
  HTMLCanvasElement.prototype.getContext = (() => ({ drawImage: (b: Bmp) => void drawn.push(b) })) as never;
});

afterEach(() => {
  proto.getBoundingClientRect = origRect;
  delete g.ResizeObserver;
});

const flushRaf = (): void => {
  const q = rafQueue;
  rafQueue = [];
  for (const f of q) f();
};

function setup(overrides: Parameters<typeof fakeCtx>[0] = {}) {
  const fc = fakeCtx(overrides);
  const host = document.createElement("div");
  document.body.append(host);
  const vp = mountViewport(host, fc.ctx);
  const canvas = vp.root.querySelector<HTMLCanvasElement>("canvas")!;
  const ime = vp.root.querySelector<HTMLTextAreaElement>("textarea")!;
  const inputs = () => fc.stream.sent.filter((m) => m.type === "input").map((m) => (m as { event: Record<string, unknown> }).event);
  return { ...fc, vp, canvas, ime, inputs, host };
}

const mouse = (type: string, init: Record<string, unknown> = {}) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 110, clientY: 70, ...init });
const key = (type: string, init: Record<string, unknown>) => new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });

describe("helpers", () => {
  test("toPagePoint scales the canvas box to the page size", () => {
    expect(toPagePoint(110, 70, { left: 10, top: 20, width: 200, height: 100 }, { w: 400, h: 300 })).toEqual({ x: 200, y: 150 });
    expect(toPagePoint(5, 5, { left: 0, top: 0, width: 0, height: 0 }, { w: 400, h: 300 })).toEqual({ x: 5, y: 5 });
  });

  test("keyMessage carries key, code, modifiers and repeat", () => {
    expect(keyMessage("down", { key: "a", code: "KeyA", ctrlKey: true, repeat: true })).toEqual({
      type: "input",
      event: { type: "key", action: "down", key: "a", code: "KeyA", modifiers: { alt: false, ctrl: true, meta: false, shift: false }, repeat: true },
    });
  });

  test("wheelMessage multiplies lines by 16 and pages by the height", () => {
    const base = { deltaX: 1, deltaY: 2 };
    expect((wheelMessage({ ...base, deltaMode: 0 }, { x: 1, y: 2 }, 300).event as { deltaY: number }).deltaY).toBe(2);
    expect((wheelMessage({ ...base, deltaMode: 1 }, { x: 1, y: 2 }, 300).event as { deltaY: number }).deltaY).toBe(32);
    expect((wheelMessage({ ...base, deltaMode: 2 }, { x: 1, y: 2 }, 300).event as { deltaY: number }).deltaY).toBe(600);
  });

  test("isAppChord matches global and browser bindings only", () => {
    const b = [
      { scope: "global", bindings: [["Ctrl+K", "Ctrl+S"]] },
      { scope: "browser", bindings: [["F5"]] },
      { scope: "agents", bindings: [["Ctrl+J"]] },
    ];
    expect(isAppChord("Ctrl+K", b)).toBe(true);
    expect(isAppChord("F5", b)).toBe(true);
    expect(isAppChord("Ctrl+J", b)).toBe(false);
    expect(isAppChord(undefined, b)).toBe(false);
  });
});

describe("mountViewport", () => {
  test("builds the viewport with its hosts and key engine attributes", () => {
    const { vp } = setup();
    expect(vp.root.classList.contains("nc-viewport")).toBe(true);
    expect(vp.root.hasAttribute("data-keys-own")).toBe(true);
    expect(vp.root.getAttribute("data-keys-allow")).toBe("*");
    for (const sel of [".nc-viewport-frame", ".nc-viewport-page canvas", ".nc-viewport-stage", ".nc-viewport-pause", ".nc-viewport-dialog"]) {
      expect(vp.root.querySelector(sel)).not.toBeNull();
    }
    expect(vp.frame).toBe(vp.root.querySelector(".nc-viewport-frame") as HTMLElement);
  });

  test("reports the viewport size, never 0, and again on resize", () => {
    const { stream } = setup();
    expect(stream.sent.find((m) => m.type === "viewport")).toEqual({ type: "viewport", w: 800, h: 600, dpr: 1 });
    rects.root = { left: 0, top: 0, width: 0, height: 0 };
    resizeCbs[0]!();
    const last = [...stream.sent].reverse().find((m) => m.type === "viewport") as { w: number; h: number };
    expect(last.w).toBe(1);
    expect(last.h).toBe(1);
    rects.root = { left: 0, top: 0, width: 800, height: 600 };
  });

  test("reports visibility from focus and mount state", () => {
    const { stream, vp } = setup();
    const vis = () => stream.sent.filter((m) => m.type === "visible").map((m) => (m as { visible: boolean }).visible);
    const first = vis();
    expect(first.length).toBe(1);
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    expect(vis().length).toBeGreaterThanOrEqual(1);
    vp.dispose();
    expect(vis().at(-1)).toBe(false);
  });

  test("draws only the newest frame, one draw per animation frame", async () => {
    const { stream, canvas } = setup();
    stream.pushFrame(new Uint8Array([1]), 1);
    stream.pushFrame(new Uint8Array([2]), 2);
    const [first, second] = bitmaps;
    const b2 = bmp();
    second!.resolve(b2);
    await tick();
    const b1 = bmp();
    first!.resolve(b1);
    await tick();
    expect(closed).toContain(b1);
    expect(drawn.length).toBe(0);
    flushRaf();
    expect(drawn).toEqual([b2]);
    expect(canvas.width).toBe(4);
    expect(closed).toContain(b2);
  });

  test("several decoded frames within one animation frame draw once", async () => {
    const { stream } = setup();
    stream.pushFrame(new Uint8Array([1]), 1);
    bitmaps[0]!.resolve(bmp());
    await tick();
    stream.pushFrame(new Uint8Array([2]), 2);
    bitmaps[1]!.resolve(bmp());
    await tick();
    flushRaf();
    expect(drawn.length).toBe(1);
  });

  test("a frame decoded after dispose is dropped", async () => {
    const { stream, vp } = setup();
    stream.pushFrame(new Uint8Array([1]), 1);
    vp.dispose();
    const b = bmp();
    bitmaps[0]!.resolve(b);
    await tick();
    flushRaf();
    expect(drawn.length).toBe(0);
    expect(closed).toContain(b);
  });

  test("dims while the active tab loads", () => {
    const { vp, push } = setup();
    const tab = (loading: boolean) => ({ id: "t1", url: "https://a", title: "a", loading }) as unknown as BrowserTabInfo;
    push({ type: "tabs", tabs: [tab(true)], active: "t1" });
    expect(vp.page.getAttribute("aria-busy")).toBe("true");
    push({ type: "tabs", tabs: [tab(false)], active: "t1" });
    expect(vp.page.getAttribute("aria-busy")).toBe("false");
  });

  test("shows connecting and disconnected while the stream is not open", () => {
    const { vp, stream } = setup();
    const status = vp.root.querySelector<HTMLElement>(".br-streamstat")!;
    expect(status.hidden).toBe(true);
    stream.setState("connecting");
    expect(status.hidden).toBe(false);
    expect(status.textContent).toContain("Connecting");
    stream.setState("disconnected");
    expect(status.textContent).toContain("Disconnected");
    stream.setState("open");
    expect(status.hidden).toBe(true);
  });

  test("follows the emulation of the active tab and scales the mouse to it", () => {
    const { vp, push, canvas, inputs } = setup();
    const tab = { id: "t1", url: "https://a", title: "a", loading: false } as unknown as BrowserTabInfo;
    push({ type: "tabs", tabs: [tab], active: "t1" });
    push({ type: "emulation", tab: "t1", emulation: { width: 400, height: 300, dpr: 2, mobile: true } });
    expect(vp.frame.hasAttribute("data-emu")).toBe(true);
    expect(vp.frame.style.getPropertyValue("--vp-w")).toBe("400px");
    canvas.dispatchEvent(mouse("mousedown", { button: 0, detail: 2 }));
    expect(inputs().at(-1)).toMatchObject({ type: "mouse", action: "down", x: 200, y: 150, button: "left", clickCount: 2 });
    expect(vp.toLocal(200, 150)).toEqual({ x: 110, y: 70 });
    push({ type: "emulation", tab: "t1", emulation: null });
    expect(vp.frame.hasAttribute("data-emu")).toBe(false);
    canvas.dispatchEvent(mouse("mouseup", { button: 0 }));
    expect(inputs().at(-1)).toMatchObject({ x: 100 * (800 / 200), y: 50 * (600 / 100) });
  });

  test("coalesces moves per animation frame and sends the held button", () => {
    const { canvas, inputs } = setup();
    canvas.dispatchEvent(mouse("mousemove", { clientX: 20, buttons: 1 }));
    canvas.dispatchEvent(mouse("mousemove", { clientX: 30, buttons: 1 }));
    canvas.dispatchEvent(mouse("mousemove", { clientX: 60, buttons: 2 }));
    expect(inputs().length).toBe(0);
    flushRaf();
    const moves = inputs();
    expect(moves.length).toBe(1);
    expect(moves[0]).toMatchObject({ type: "mouse", action: "move", button: "right" });
    expect(moves[0]!.x).toBe((60 - 10) * (800 / 200));
  });

  test("a button press flushes the pending move first", () => {
    const { canvas, inputs } = setup();
    canvas.dispatchEvent(mouse("mousemove", {}));
    canvas.dispatchEvent(mouse("mousedown", { button: 0 }));
    expect(inputs().map((e) => e.action)).toEqual(["move", "down"]);
  });

  test("left-down focuses the hidden textarea and suppresses the context menu", () => {
    const { canvas, ime } = setup();
    canvas.dispatchEvent(mouse("mousedown", { button: 0 }));
    expect(document.activeElement).toBe(ime);
    const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    canvas.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
  });

  test("wheel lines are multiplied by 16", () => {
    const { canvas, inputs } = setup();
    const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 110, clientY: 70, deltaY: 3, deltaMode: 1 });
    canvas.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(inputs().at(-1)).toMatchObject({ type: "wheel", deltaY: 48 });
  });

  test("keys go as key messages and composing keys are ignored", () => {
    const { ime, inputs } = setup();
    const down = key("keydown", { key: "a", code: "KeyA" });
    ime.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    ime.dispatchEvent(key("keyup", { key: "a", code: "KeyA" }));
    ime.dispatchEvent(key("keydown", { key: "b", code: "KeyB", isComposing: true }));
    ime.dispatchEvent(key("keydown", { key: "Process", code: "KeyB" }));
    expect(inputs().map((e) => `${e.action}:${e.key}`)).toEqual(["down:a", "up:a"]);
  });

  test("committed composition text goes as text", () => {
    const { ime, inputs } = setup();
    ime.value = "x";
    const e = new Event("compositionend", { bubbles: true }) as Event & { data: string };
    e.data = "ã";
    ime.dispatchEvent(e);
    expect(inputs().at(-1)).toEqual({ type: "text", text: "ã" });
    expect(ime.value).toBe("");
  });

  test("Ctrl+V is not forwarded and the paste event sends the text", () => {
    const { ime, inputs } = setup();
    const v = key("keydown", { key: "v", code: "KeyV", ctrlKey: true });
    ime.dispatchEvent(v);
    expect(v.defaultPrevented).toBe(false);
    expect(inputs().length).toBe(0);
    const p = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    p.clipboardData = { getData: () => "pasted" };
    ime.dispatchEvent(p);
    expect(inputs().at(-1)).toEqual({ type: "text", text: "pasted" });
  });

  test("a chord bound to a global or browser command is not forwarded", () => {
    const { ime, inputs } = setup();
    const off = registerCommand({ id: "browser.test-rebound", title: "t", scope: "browser", keys: ["Ctrl+Shift+Y"], run: () => {} });
    const bound = key("keydown", { key: "Y", code: "KeyY", ctrlKey: true, shiftKey: true });
    ime.dispatchEvent(bound);
    expect(bound.defaultPrevented).toBe(false);
    expect(inputs().length).toBe(0);
    off();
    const free = key("keydown", { key: "Y", code: "KeyY", ctrlKey: true, shiftKey: true });
    ime.dispatchEvent(free);
    expect(free.defaultPrevented).toBe(true);
    expect(inputs().length).toBe(1);
  });

  test("chord sends ctrl down and up", () => {
    const { vp, inputs } = setup();
    vp.chord("c");
    expect(inputs().map((e) => `${e.action}:${e.key}:${e.code}`)).toEqual(["down:c:KeyC", "up:c:KeyC"]);
  });

  test("paste reads the clipboard and sends it as text", async () => {
    const { vp, inputs } = setup();
    clipboardRead = async () => "clip";
    await vp.paste();
    expect(inputs().at(-1)).toEqual({ type: "text", text: "clip" });
  });

  test("a failed clipboard read reports on the error bar", async () => {
    const { vp, errors, inputs } = setup();
    clipboardRead = async () => {
      throw new Error("denied");
    };
    await vp.paste();
    expect(errors).toEqual(["Could not read the clipboard."]);
    expect(inputs().length).toBe(0);
  });

  test("a clipboard message writes the system clipboard", async () => {
    const { push } = setup();
    push({ type: "clipboard", text: "copied" });
    await tick();
    expect(clipboardText).toBe("copied");
  });

  test("dispose removes the root, stops input and is idempotent", () => {
    const { vp, canvas, stream, inputs, host } = setup();
    vp.dispose();
    vp.dispose();
    expect(host.contains(vp.root)).toBe(false);
    canvas.dispatchEvent(mouse("mousedown", { button: 0 }));
    expect(inputs().length).toBe(0);
    expect(stream.sent.filter((m) => m.type === "visible" && !m.visible).length).toBe(1);
  });
});
