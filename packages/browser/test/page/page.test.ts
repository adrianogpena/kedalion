import { describe, expect, test } from "bun:test";
import type { CdpSession } from "@kedalion/cdp";
import { callKd, clampMaxChars, installPageLib, PAGE_LIB_VERSION, pageLibSource, renderGrids, renderSnapshot } from "../../src/ext/g6";
import type { PageSnapshot } from "../../src/ext/g6";

type Call = { method: string; params: any };
function fakeSession(handler: (method: string, params: any) => any): CdpSession & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    async send(method: string, params?: any) {
      calls.push({ method, params });
      return handler(method, params);
    },
    on: () => () => undefined,
  };
}

const snap = (over: Partial<PageSnapshot> = {}): PageSnapshot => ({
  title: "Home",
  url: "http://x/",
  headings: [{ level: 1, text: "Welcome" }],
  links: [{ text: "About", href: "http://x/about" }],
  fields: [{ tag: "input", type: "text", name: "q", value: "abc", selector: "#q" }],
  text: "Hello world, this is the visible text of the page.",
  ...over,
});

describe("page library", () => {
  test("parses as one expression and carries the version", () => {
    const src = pageLibSource();
    expect(() => new Function(`return ${src}`)).not.toThrow();
    expect(PAGE_LIB_VERSION).toBe(6);
    expect(src).toContain("v === 6");
    expect(src).toContain("window.__kd = kd");
    for (const m of ["snapshot", "cands", "probe", "markdown", "loadLazy", "grids", "images", "challenge", "refs", "sameLink"]) {
      expect(src).toContain(`kd.${m} =`);
    }
  });

  test("installPageLib registers the script for new documents", async () => {
    const s = fakeSession(() => ({ identifier: "7" }));
    expect(await installPageLib(s)).toBe("7");
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]!.method).toBe("Page.addScriptToEvaluateOnNewDocument");
    expect(s.calls[0]!.params.runImmediately).toBe(true);
    expect(s.calls[0]!.params.source).toBe(pageLibSource());
  });

  test("installPageLib falls back to one evaluate when runImmediately is refused", async () => {
    const s = fakeSession((method, params) => {
      if (method === "Page.addScriptToEvaluateOnNewDocument") {
        if (params.runImmediately) throw new Error("unsupported");
        return { identifier: "9" };
      }
      return {};
    });
    expect(await installPageLib(s)).toBe("9");
    expect(s.calls.map((c) => c.method)).toEqual(["Page.addScriptToEvaluateOnNewDocument", "Page.addScriptToEvaluateOnNewDocument", "Runtime.evaluate"]);
  });

  test("callKd evaluates with kd bound and parses the JSON value", async () => {
    const s = fakeSession(() => ({ result: { type: "string", value: JSON.stringify({ a: [1, 2] }) } }));
    expect(await callKd<{ a: number[] }>(s, "kd.refs([0])")).toEqual({ a: [1, 2] });
    const p = s.calls[0]!.params;
    expect(s.calls[0]!.method).toBe("Runtime.evaluate");
    expect(p.awaitPromise).toBe(true);
    expect(p.returnByValue).toBe(true);
    expect(p.userGesture).toBe(true);
    expect(p.expression).toContain("kd.refs([0])");
    expect(p.expression).toContain("JSON.stringify(v)");
    expect(p.contextId).toBeUndefined();
  });

  test("callKd passes the frame context and returns null for undefined", async () => {
    const s = fakeSession(() => ({ result: { type: "string", value: "null" } }));
    expect(await callKd(s, "undefined", { frameContextId: 5 })).toBeNull();
    expect(s.calls[0]!.params.contextId).toBe(5);
  });

  test("callKd reports a page exception", async () => {
    const s = fakeSession(() => ({ exceptionDetails: { exception: { description: "Error: boom" } } }));
    await expect(callKd(s, "kd.x()")).rejects.toThrow("Error: boom");
  });

  test("callKd times out with the timeout code", async () => {
    const s = fakeSession(() => new Promise(() => undefined));
    const err: any = await callKd(s, "kd.probe('e1')", { timeoutMs: 30 }).catch((e) => e);
    expect(err.code).toBe("timeout");
    expect(err.message).toContain("did not answer within 0.03s");
  });
});

describe("clampMaxChars", () => {
  test("defaults and clamps to 200..19000", () => {
    expect(clampMaxChars()).toBe(8000);
    expect(clampMaxChars(10)).toBe(200);
    expect(clampMaxChars(50000)).toBe(19000);
    expect(clampMaxChars(5000)).toBe(5000);
  });
});

describe("renderSnapshot", () => {
  test("renders every section within a large budget", () => {
    const out = renderSnapshot(snap(), { maxChars: 5000 });
    expect(out).toContain("Title: Home");
    expect(out).toContain("# Welcome");
    expect(out).toContain('input[text] q #q = "abc"');
    expect(out).toContain("- About -> http://x/about");
    expect(out).toContain("Hello world");
  });

  test("masks password fields whatever the type casing", () => {
    const out = renderSnapshot(snap({ fields: [{ tag: "input", type: "PASSWORD", name: "p", value: "secret", selector: "#p" }] }), { maxChars: 5000 });
    expect(out).toContain('= "***"');
    expect(out).not.toContain("secret");
  });

  test("stays within the budget and drops text before links before fields", () => {
    const links = Array.from({ length: 50 }, (_, i) => ({ text: `link ${i}`, href: `http://x/${i}` }));
    const out = renderSnapshot(snap({ links, text: "T".repeat(5000) }), { maxChars: 400 });
    expect(out.length).toBeLessThanOrEqual(400);
    expect(out).toContain("# Welcome");
    expect(out).toContain("#q");
    expect(out).toContain("more not shown");
    expect(out).not.toContain("Text:");
  });

  test("pages a list with offset", () => {
    const links = Array.from({ length: 50 }, (_, i) => ({ text: `link ${i}`, href: `http://x/${i}` }));
    const out = renderSnapshot(snap({ links }), { maxChars: 8000, section: "links", limit: 10, offset: 10 });
    expect(out).toContain("link 10 ");
    expect(out).not.toContain("link 9 ");
    expect(out).toContain("... +30 more not shown; pass offset=20");
  });

  test("lists sprites first and previews images unless section=images", () => {
    const images = Array.from({ length: 12 }, (_, i) => ({ ref: `e${i + 1}`, name: `pic_${i}.png`, alt: `pic ${i}.png`, src: `http://x/pic_${i}.png`, w: 56, h: 56, loaded: i > 0, near: "Intro" }));
    const sprites = [{ sheet: "http://x/Sheet.png", name: "Sheet.png", count: 1052, cells: [{ ref: "e99", name: "Beet", pos: "-72px -360px", w: 34, h: 34 }] }];
    const s = snap({ images: { images, sprites } });
    const full = renderSnapshot(s, { maxChars: 5000 });
    expect(full).toContain("- sprite Sheet.png: 1052 cells (34x34), e.g. e99 Beet @ -72px -360px -> http://x/Sheet.png");
    expect(full).toContain('- e1 pic_0.png 56x56 [not loaded] near "Intro" -> http://x/pic_0.png');
    expect(full).toContain("pass section=images for all");
    expect(full.indexOf("sprite Sheet.png")).toBeLessThan(full.indexOf("e1 pic_0.png"));
    const only = renderSnapshot(s, { maxChars: 5000, section: "images" });
    expect(only).toContain("pic_11.png");
    expect(only).not.toContain("Text:");
  });

  test("flags a bot check", () => {
    expect(renderSnapshot(snap({ challenge: "Cloudflare" }), { maxChars: 5000 })).toContain("Bot check: the page shows a Cloudflare check");
  });

  test("truncates the visible text to what is left", () => {
    const out = renderSnapshot(snap({ text: "W".repeat(5000) }), { maxChars: 600 });
    expect(out.length).toBeLessThanOrEqual(600);
    expect(out).toContain("Text:");
    expect(out.endsWith("...")).toBe(true);
  });

  test("folds long runs of similar clickables in a full snapshot only", () => {
    const clickable = Array.from({ length: 20 }, (_, i) => ({ ref: `e${i + 1}`, tag: "td", text: `Tile ${i}`, sig: "TD.tile" }));
    const full = renderSnapshot(snap({ clickable }), { maxChars: 5000 });
    expect(full).toContain("e6 ");
    expect(full).not.toContain("e7 ");
    expect(full).toContain("14 similar items folded (14 TD.tile); pass section=clickable (with scope) to list them all");
    expect(renderSnapshot(snap({ clickable }), { maxChars: 5000, section: "clickable" })).toContain("e20 ");
  });

  test("renders a grid section as TSV with the skipped note", () => {
    const grids = [{ name: "#isc_1", headers: ["Id", "State"], rows: [["1", "OK"], ["2", "Error\tx"]], cols: 2 }];
    expect(renderGrids(grids)).toBe(["Grid #isc_1 (2 rows x 2 cols)", "Id\tState", "1\tOK", "2\tError x"].join("\n"));
    const out = renderSnapshot(snap({ grids, gridsSkipped: ["#a"] }), { maxChars: 5000, section: "grid" });
    expect(out).toContain("Grid #isc_1");
    expect(out).toContain("1 grid with fewer rows than minRows left out: #a");
  });
});
