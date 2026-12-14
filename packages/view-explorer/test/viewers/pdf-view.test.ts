import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import type { ViewerContext } from "../../src/viewers/frame";
import type { PdfLib } from "../../src/viewers/pdf-view";

useDom();

let createPdfViewer: typeof import("../../src/viewers/pdf-view").createPdfViewer;
beforeAll(async () => {
  ({ createPdfViewer } = await import("../../src/viewers/pdf-view"));
  globalThis.IntersectionObserver = class {
    constructor(private cb: (entries: unknown[]) => void) {}
    observe(target: Element) {
      this.cb([{ target, isIntersecting: true }]);
    }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  HTMLCanvasElement.prototype.getContext = (() => ({})) as never;
});

afterEach(() => document.body.replaceChildren());

const fakeLib = (broken = false) => {
  const rendered: string[] = [];
  const page = (number: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 200 * scale }),
    render: ({ viewport }: { viewport: { width: number } }) => {
      rendered.push(`${number}@${viewport.width}`);
      return { promise: Promise.resolve(), cancel() {} };
    },
  });
  const pdf = {
    numPages: 3,
    getPage: async (n: number) => page(n),
    getOptionalContentConfig: async () => ({ getGroups: () => null }),
  };
  const lib = {
    getDocument: () => {
      const promise = broken ? Promise.reject(new Error("Invalid PDF structure.")) : Promise.resolve(pdf);
      return { promise, destroy: async () => {} };
    },
  } as unknown as PdfLib;
  return { lib, rendered };
};

async function setup(broken = false) {
  const host = document.createElement("div");
  document.body.append(host);
  const { lib, rendered } = fakeLib(broken);
  const ctx = { host, signal: new AbortController().signal, raw: async () => new Blob(["%PDF-1.7"]) };
  await createPdfViewer(async () => lib)(ctx as unknown as ViewerContext);
  await Bun.sleep(0);
  const $ = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  return { host, rendered, $ };
}

describe("pdf viewer", () => {
  test("draws the pages", async () => {
    const { host, rendered } = await setup();
    expect(rendered).toEqual(["1@100", "2@100", "3@100"]);
    expect(host.querySelectorAll("canvas")).toHaveLength(3);
  });

  test("zoom redraws at the new scale", async () => {
    const { rendered, $ } = await setup();
    $("button[data-act=in]").click();
    await Bun.sleep(0);
    expect($(".ex-pdf-zoom").textContent).toBe("125%");
    expect(rendered.at(-1)).toBe("3@125");
    expect($("[data-act=fit]").getAttribute("aria-pressed")).toBe("false");
  });

  test("the page box clamps to the document", async () => {
    const { $ } = await setup();
    const input = $<HTMLInputElement>(".ex-pdf-page");
    input.value = "9";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(input.value).toBe("3");
  });

  test("a bad PDF shows a banner", async () => {
    const { $ } = await setup(true);
    expect($(".nc-banner").textContent).toContain("Invalid PDF structure.");
  });
});
