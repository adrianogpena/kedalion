import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { RpcError } from "../../../ui/src/core/rpc";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import type { TabView } from "../../src/panes";
import type { ExplorerState, Route, Tab } from "../../src/types";
import type { FileTabOptions } from "../../src/viewers/frame";

useDom();

let mountFileTab: typeof import("../../src/viewers/frame").mountFileTab;
let hexDump: typeof import("../../src/viewers/hex").hexDump;
let declareNamespaces: typeof import("../../src/viewers/image").declareNamespaces;
beforeAll(async () => {
  ({ mountFileTab } = await import("../../src/viewers/frame"));
  ({ hexDump } = await import("../../src/viewers/hex"));
  ({ declareNamespaces } = await import("../../src/viewers/image"));
});

let view: TabView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 0));
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

function setup(path: string, opts: { status?: "ready" | "binary"; text?: string; raw?: FileTabOptions["raw"]; size?: number } = {}) {
  const calls: string[] = [];
  const limits: (number | undefined)[] = [];
  const buffer = {
    status: signal<string>(opts.status ?? "ready"),
    text: signal(opts.text ?? ""),
    ref: signal({ project: "p", path }),
    dirty: signal(false),
    error: signal(undefined),
    reload: async () => true,
  };
  let opened = false;
  let changed = (_: unknown) => {};
  const state = {
    deps: {
      setting: () => undefined,
      call: async (name: string) => (calls.push(name), { size: opts.size ?? 0 }),
      notify: { notice: () => {} },
    },
    buffers: { open: () => ((opened = true), buffer), of: () => (opened ? buffer : undefined) },
    changes: { on: (fn: (e: unknown) => void) => ((changed = fn), () => {}), own: () => {} },
  } as unknown as ExplorerState;
  const host = document.createElement("div");
  document.body.append(host);
  const sources: string[] = [];
  const tab: Tab<Route> = { id: "t1", route: { kind: "file", project: "p", path }, back: [], forward: [] };
  view = mountFileTab(state, host, tab, {
    source: (_tab, el) => {
      sources.push(path);
      el.append("source");
      return { destroy() {} };
    },
    raw: async (ref, o) => {
      limits.push(o?.limit);
      return opts.raw ? opts.raw(ref, o) : new Blob([new Uint8Array([72, 105, 0])]);
    },
  });
  return { calls, limits, sources, tab, opened: () => opened, change: (e: unknown) => changed(e) };
}

describe("file tab", () => {
  test("an image loads the bytes without a buffer, and keys change the zoom", async () => {
    const s = setup("a/logo.png");
    await settle();
    expect(s.opened()).toBe(false);
    expect($(".ex-image img").getAttribute("src")).toStartWith("blob:");
    const stage = $(".ex-image");
    expect(stage.dataset.fit).toBe("true");
    stage.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
    expect(stage.dataset.fit).toBe("false");
    expect($(".nc-ed-status").textContent).toContain("125%");
    stage.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true }));
    expect(stage.dataset.fit).toBe("true");
  });

  test("svg opens in preview and Edit mounts the source", async () => {
    const s = setup("icon.svg", { text: "<svg/>" });
    await settle();
    expect(s.sources).toEqual([]);
    expect($(".ex-image img")).not.toBeNull();
    const edit = $<HTMLInputElement>('input[value="edit"]');
    edit.checked = true;
    edit.dispatchEvent(new Event("change", { bubbles: true }));
    expect(s.sources).toEqual(["icon.svg"]);
    expect($(".ex-view-pre").hidden).toBe(true);
  });

  test("video gets native controls without autoplay", async () => {
    setup("clip.mp4");
    await settle();
    const video = $("video");
    expect(video.hasAttribute("controls")).toBe(true);
    expect(video.hasAttribute("autoplay")).toBe(false);
  });

  test("a font shows the sample at several sizes", async () => {
    const real = (globalThis as { FontFace?: unknown }).FontFace;
    (globalThis as { FontFace?: unknown }).FontFace = class {
      load = async () => this;
    };
    const fonts = Object.getOwnPropertyDescriptor(document, "fonts");
    Object.defineProperty(document, "fonts", { configurable: true, value: { add: () => {}, delete: () => true } });
    try {
      setup("a.woff2");
      await settle();
      expect(document.querySelectorAll("p[data-px]")).toHaveLength(5);
      const input = $<HTMLInputElement>("input.ex-font-input");
      input.value = "Abc";
      input.dispatchEvent(new Event("input"));
      expect($("p[data-px] > span").textContent).toBe("Abc");
      view!.destroy();
      view = undefined;
    } finally {
      (globalThis as { FontFace?: unknown }).FontFace = real;
      if (fonts) Object.defineProperty(document, "fonts", fonts);
      else delete (document as { fonts?: unknown }).fonts;
    }
  });

  test("hex asks for the first 64 KiB and says when the file is longer", async () => {
    const s = setup("a.bin", { raw: async () => new Blob([new Uint8Array(65536)]), size: 70000 });
    await settle();
    expect(s.limits).toEqual([65536]);
    expect(s.calls).toEqual(["files.stat"]);
    expect($(".nc-banner").textContent).toContain("65,536 bytes of 70,000");
  });

  test("a text read that is binary falls back to hex, else says so", async () => {
    setup("data.zzz", { status: "binary" });
    await settle();
    expect($(".ex-hex").textContent).toContain("48 69 00");
    view!.destroy();
    document.body.replaceChildren();
    setup("data.zzz", { status: "binary", raw: async () => Promise.reject(new Error("no")) });
    await settle();
    expect($(".ex-view-pre").textContent).toContain("Binary file, no preview");
  });

  test("too large offers Retry and, for an allowed type, the default app", async () => {
    const tooLarge = async () => Promise.reject(new RpcError(400, "invalid", "fileTooLarge", "The file is too large to show."));
    const s = setup("big.png", { raw: tooLarge });
    await settle();
    expect($(".ex-center p").textContent).toBe("The file is too large to show.");
    $('[data-act="open"]').click();
    expect(s.calls).toEqual(["files.open"]);
    $('[data-act="retry"]').click();
    await settle();
    expect(s.limits).toHaveLength(2);
  });

  test("a change on disk loads the bytes again", async () => {
    const s = setup("a.png");
    await settle();
    s.change({ project: "p", reload: false, changes: [{ path: "other.png", kind: "changed" }] });
    s.change({ project: "p", reload: false, changes: [{ path: "a.png", kind: "changed" }] });
    await settle();
    expect(s.limits).toHaveLength(2);
  });

  test("another path of the same bytes needs a new view", () => {
    const s = setup("a.png");
    expect(view!.update!(s.tab)).toBe(true);
    expect(view!.update!({ ...s.tab, route: { kind: "file", project: "p", path: "b.png" } })).toBe(false);
  });
});

describe("helpers", () => {
  test("hexDump pads a short row", () => {
    expect(hexDump(new Uint8Array([65, 0]))).toBe(`00000000  ${"41 00".padEnd(47)}  A.`);
  });

  test("declareNamespaces adds a used, undeclared prefix", () => {
    expect(declareNamespaces('<svg inkscape:version="1"/>')).toContain("xmlns:inkscape=");
    expect(declareNamespaces("<svg/>")).toBe("<svg/>");
  });
});
