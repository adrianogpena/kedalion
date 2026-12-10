import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReadTools } from "../../src/ext/g8";
import { setBrowserService } from "../../src/holder";
import { ctxOf, deps, fakeService, fakeSession, rec } from "./fake";

afterEach(() => setBrowserService(undefined));

const run = (name: string, args: Record<string, unknown>, d = deps()) => createReadTools(d).find((x) => x.name === name)!.handler(ctxOf("L1"), args) as Promise<any>;

const png = (w: number, h: number, size = 100) => {
  const b = Buffer.alloc(Math.max(size, 33));
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b.toString("base64");
};

describe("browser_screenshot", () => {
  test("clip errors", async () => {
    fakeService({ tabs: [rec({ id: "t1" })] });
    for (const clip of ["1,2,3", "a,b,c,d", "0,0,0,10", "0,0,10,-5"]) {
      await expect(run("browser_screenshot", { clip })).rejects.toMatchObject({
        code: "invalid_args",
        message: 'clip must be "x,y,width,height" with a positive width and height.',
      });
    }
  });

  test("pdf with selector or clip is invalid", async () => {
    fakeService({ tabs: [rec({ id: "t1" })] });
    await expect(run("browser_screenshot", { pdf: true, selector: "#a" })).rejects.toMatchObject({ code: "invalid_args" });
    await expect(run("browser_screenshot", { pdf: true, clip: "0,0,5,5" })).rejects.toMatchObject({ code: "invalid_args" });
  });

  test("a viewport shot returns the image alone", async () => {
    const session = fakeSession((m) => (m === "Page.captureScreenshot" ? { data: png(800, 600) } : {}));
    fakeService({ tabs: [rec({ id: "t1" })], session });
    const r = await run("browser_screenshot", {});
    expect(r.content).toEqual([{ type: "image", data: png(800, 600), mimeType: "image/png" }]);
    expect(session.calls[0]!.params).toEqual({ format: "png" });
  });

  test("a selector without a match is not_found; the box is united unless exact", async () => {
    const none = fakeSession((m) => (m === "Runtime.evaluate" ? { result: { value: null, type: "object", subtype: "null" } } : {}));
    fakeService({ tabs: [rec({ id: "t1" })], session: none });
    await expect(run("browser_screenshot", { selector: "#x" })).rejects.toMatchObject({ code: "not_found" });
    const hit = fakeSession((m) => (m === "Runtime.evaluate" ? { result: { value: { x: 10, y: 20, width: 300, height: 200 } } } : { data: png(300, 200) }));
    fakeService({ tabs: [rec({ id: "t1" })], session: hit });
    await run("browser_screenshot", { selector: "#x", clip: "5,6,50,60", scale: 9 });
    const shot = hit.calls.find((c) => c.method === "Page.captureScreenshot")!;
    expect(shot.params.clip).toEqual({ x: 15, y: 26, width: 50, height: 60, scale: 3 });
    expect(shot.params.captureBeyondViewport).toBe(true);
  });

  test("a large capture is re-taken at a smaller scale and says so", async () => {
    let n = 0;
    const session = fakeSession((m) => {
      if (m === "Page.getLayoutMetrics") return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 3200, clientHeight: 1000 } };
      if (m === "Page.captureScreenshot") return { data: n++ === 0 ? png(3200, 1000) : png(1600, 500) };
      return {};
    });
    fakeService({ tabs: [rec({ id: "t1" })], session });
    const r = await run("browser_screenshot", {});
    expect(r.content[0]).toEqual({ type: "text", text: "Scaled to 1600x500 (page area 3200x1000); pass clip or selector for detail." });
    expect(r.content[1].type).toBe("image");
    const retake = session.calls.filter((c) => c.method === "Page.captureScreenshot")[1]!;
    expect(retake.params.clip).toEqual({ x: 0, y: 0, width: 3200, height: 1000, scale: 0.5 });
  });

  test("an image that stays over 2 MB is refused", async () => {
    const big = png(1000, 1000, 3 * 1024 * 1024);
    fakeService({ tabs: [rec({ id: "t1" })], session: fakeSession((m) => (m === "Page.captureScreenshot" ? { data: big } : { cssVisualViewport: { clientWidth: 1000, clientHeight: 1000 } })) });
    await expect(run("browser_screenshot", {})).rejects.toMatchObject({ code: "invalid_args", message: "The image is too large; pass clip or selector." });
  });

  test("pdf is saved under Downloads/kedalion/<host>", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kd-g8-pdf-"));
    try {
      const pdf = Buffer.from("%PDF-1.4\n/Type /Pages\n/Type /Page\n/Type /Page\n%%EOF");
      fakeService({
        tabs: [rec({ id: "t1", url: "https://docs.example.test:8443/a", title: "My: Title" })],
        session: fakeSession((m) => (m === "Page.printToPDF" ? { data: pdf.toString("base64") } : {})),
        downloads: dir,
      });
      const out = await run("browser_screenshot", { pdf: true });
      const m = /^Saved PDF 1 KB, 2 pages to (.+)$/.exec(out);
      expect(m).not.toBeNull();
      const path = m![1]!;
      expect(path.startsWith(join(dir, "kedalion", "docs.example.test_8443"))).toBe(true);
      expect(path).toMatch(/My_ Title-\d{8}-\d{6}\.pdf$/);
      expect(readFileSync(path).equals(pdf)).toBe(true);
      expect(existsSync(`${path}.kd-tmp`)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("browser_console", () => {
  test("line format, stack and empty", async () => {
    fakeService({
      tabs: [rec({ id: "t1" })],
      console: [
        { id: 3, level: "error", text: "boom", source: { url: "https://a.test/x.js", line: 7 }, stack: "at f (x.js:1:1)\nat g (x.js:2:2)" },
        { id: 4, level: "log", text: "hi", frame: "iframe" },
      ],
    });
    const r = await run("browser_console", {});
    expect(r.text).toBe("#3 [error] boom  (https://a.test/x.js:7)\n    at f (x.js:1:1)\n    at g (x.js:2:2)\n#4 [log] {iframe} hi");
    expect(r.hint).toBe("Pass a smaller limit, or since=<last id> for newer messages.");
    fakeService({ tabs: [rec({ id: "t1" })], console: [] });
    expect(await run("browser_console", {})).toBe("No console messages.");
  });

  test("reads while a dialog is open", async () => {
    fakeService({ tabs: [rec({ id: "t1" })], dialogOn: "t1", console: [] });
    expect(await run("browser_console", {})).toBe("No console messages.");
  });
});

describe("browser_eval", () => {
  test("result text, exception and saveTo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kd-g8-eval-"));
    try {
      const session = fakeSession((m, p) => {
        if (m !== "Runtime.evaluate") return {};
        if (p.expression === "boom") return { exceptionDetails: { exception: { description: "ReferenceError: boom" } } };
        return { result: { type: "object", value: { a: 1 } } };
      });
      fakeService({ tabs: [rec({ id: "t1" })], session });
      expect((await run("browser_eval", { expression: "x" })).text).toBe('{"a":1}');
      const err = await run("browser_eval", { expression: "boom" });
      expect(err.text).toBe("ReferenceError: boom");
      await expect(run("browser_eval", { expression: "x", saveTo: "relative.txt" })).rejects.toMatchObject({ code: "invalid_args", message: "Pass an absolute path, not relative.txt" });
      const file = join(dir, "deep", "out.json");
      expect(await run("browser_eval", { expression: "x", saveTo: file })).toBe(`Saved the result (7 chars) to ${file}`);
      expect(readFileSync(file, "utf8")).toBe('{"a":1}');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("browser_wait_for", () => {
  test("needs a condition", async () => {
    fakeService({ tabs: [rec({ id: "t1" })] });
    await expect(run("browser_wait_for", {})).rejects.toMatchObject({ code: "invalid_args", message: "Pass selector, text, eval or idle." });
  });

  test("found, gone and the timeout text", async () => {
    let present = true;
    const session = fakeSession((m) => (m === "Runtime.evaluate" ? { result: { value: present } } : {}));
    fakeService({ tabs: [rec({ id: "t1" })], session });
    expect(await run("browser_wait_for", { text: "Ready" })).toBe('Found text "Ready"');
    expect(await run("browser_wait_for", { selector: "#a", timeoutMs: 100 })).toBe("Found element #a");
    present = false;
    await expect(run("browser_wait_for", { selector: "#a", timeoutMs: 100 })).rejects.toMatchObject({
      code: "timeout",
      message: "Timed out after 100ms waiting for element #a",
    });
    expect(await run("browser_wait_for", { selector: "#a", gone: true })).toBe("Gone: element #a");
  });

  test("idle lists the pending requests on timeout", async () => {
    const session = fakeSession((m) => (m === "Runtime.evaluate" ? { result: { value: true } } : {}));
    fakeService({
      tabs: [rec({ id: "t1" })],
      session,
      network: [
        { id: 1, method: "POST", url: "https://a.test/poll?x=1", type: "xhr", done: false, startedAt: Date.now() },
        { id: 2, method: "GET", url: "https://a.test/static.js", type: "script", done: false, startedAt: Date.now() },
      ],
    });
    await expect(run("browser_wait_for", { text: "x", idle: true, timeoutMs: 100 })).rejects.toMatchObject({
      code: "timeout",
      message: "Timed out after 100ms waiting for network idle. Still pending: POST /poll?x=1; pass ignore=<url text> to skip pollers",
    });
    expect(await run("browser_wait_for", { idle: true, ignore: "poll" })).toBe("network idle");
  });
});

describe("browser_snapshot", () => {
  test("renders the page snapshot with the bot-check notification and cut hint", async () => {
    const snap = { title: "T", url: "https://a.test/", headings: [{ level: 1, text: "Hello" }], links: [], fields: [], text: "body", challenge: "Cloudflare" };
    const session = fakeSession((m) => (m === "Runtime.evaluate" ? { result: { value: JSON.stringify(snap) } } : {}));
    const f = fakeService({ tabs: [rec({ id: "t1" })], session });
    const r = await run("browser_snapshot", { maxChars: 50 }, deps({ knowledgeHint: () => "Site notes" }));
    expect(r.text).toContain("Title: T");
    expect(r.text).toContain("Bot check: the page shows a Cloudflare check");
    expect(r.text.endsWith("Site notes")).toBe(true);
    expect(r.hint).toBe("Pass a smaller maxChars.");
    expect(f.notified).toEqual([{ tab: "t1", reason: "bot" }]);
  });

  test("an unknown scope is not_found", async () => {
    const session = fakeSession((m) => (m === "Runtime.evaluate" ? { result: { value: JSON.stringify({ error: "No container matches scope: #zz" }) } } : {}));
    fakeService({ tabs: [rec({ id: "t1" })], session });
    await expect(run("browser_snapshot", { scope: "#zz" })).rejects.toMatchObject({ code: "not_found", message: "No container matches scope: #zz" });
  });
});
