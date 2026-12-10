import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setBrowserService } from "../../src/holder";
import { bodyOf, evalValue, fakeService, fakeSession, PNG, rec, resourceReplies, runTool, tmp, WARNING, WEBP, type Resources } from "./helpers";

afterEach(() => setBrowserService(undefined));

function session(resources: Resources, el: { tag: string; src: string; desc: string } | null = null, box: unknown = null) {
  const state = { streams: new Map<string, Buffer>() };
  const replies = resourceReplies(resources, state);
  return fakeSession((method, p) => {
    const r = replies(method, p);
    if (r !== undefined) return r;
    if (method === "Page.captureScreenshot") return { data: "U0hPVA==" };
    if (method !== "Runtime.evaluate") return {};
    const e = String(p.expression);
    if (e.includes("OffscreenCanvas")) return { result: { value: { data: "UE5H", w: 256, h: 128 } } };
    const b = bodyOf(e);
    if (b.includes("scrollIntoView")) return evalValue(el);
    if (b.includes("getBoundingClientRect")) return evalValue(box);
    return evalValue(null);
  });
}

describe("browser_image", () => {
  test("a URL is fetched, sniffed and shown as PNG with the text line", async () => {
    const s = session({ "https://x.test/a/Beet.png": { bytes: WEBP, type: "image/png" } });
    fakeService({ tabs: [rec({ id: "t1" })], session: s });
    const r = await runTool("browser_image", { url: "https://x.test/a/Beet.png", minSize: 200 });
    expect(r.content[0]).toEqual({ type: "text", text: "Beet.webp: image/webp, 14 B, shown as PNG 256x128 -> https://x.test/a/Beet.png" });
    expect(r.content[1]).toEqual({ type: "image", data: "UE5H", mimeType: "image/png" });
    const conv = s.calls.find((c) => String(c.params?.expression).includes("OffscreenCanvas"))!;
    expect(String(conv.params.expression)).toContain("200 / Math.max");
    expect(String(conv.params.expression)).toContain("1600 / Math.max");
  });

  test("an img element gives its real source", async () => {
    const s = session({ "https://x.test/real.png": { bytes: PNG, type: "image/png" } }, { tag: "IMG", src: "https://x.test/real.png", desc: '<img#hero>' });
    fakeService({ tabs: [rec({ id: "t1" })], session: s });
    const r = await runTool("browser_image", { ref: "e3" });
    expect(r.content[0].text).toBe("<img#hero>: image/png, 12 B, shown as PNG 256x128 -> https://x.test/real.png");
  });

  test("a sprite cell or CSS background is captured scaled up to minSize (max 8x)", async () => {
    const s = session({}, { tag: "DIV", src: "", desc: "<div#cell>" }, { x: 10, y: 20, width: 16, height: 16 });
    fakeService({ tabs: [rec({ id: "t1" })], session: s });
    const r = await runTool("browser_image", { selector: "#cell", minSize: 128 });
    expect(r.content[0].text).toBe("<div#cell>: captured from the page, 16x16 px shown at 8x");
    expect(r.content[1]).toEqual({ type: "image", data: "U0hPVA==", mimeType: "image/png" });
    expect(s.calls.find((c) => c.method === "Page.captureScreenshot")!.params).toEqual({ format: "png", clip: { x: 10, y: 20, width: 16, height: 16, scale: 8 }, captureBeyondViewport: true });
  });

  test("errors: none of the three, not an image, unknown ref, undecodable, not loadable", async () => {
    const s = session({ "https://x.test/doc": { bytes: Buffer.from("hello world"), type: "text/plain" } });
    fakeService({ tabs: [rec({ id: "t1" })], session: s });
    await expect(runTool("browser_image", {})).rejects.toMatchObject({ code: "invalid_args", message: "Pass ref, selector or url." });
    await expect(runTool("browser_image", { url: "https://x.test/doc" })).rejects.toMatchObject({ code: "invalid_args", message: "https://x.test/doc is not an image (text/plain, 11 B)." });
    await expect(runTool("browser_image", { ref: "e9" })).rejects.toMatchObject({ code: "not_found" });
    await expect(runTool("browser_image", { url: "file:///C:/a.png" })).rejects.toMatchObject({ code: "invalid_url" });
    const bad = fakeSession((m, p) => {
      const state = { streams: new Map<string, Buffer>() };
      const r = resourceReplies({ "https://x.test/a.png": { bytes: PNG, type: "image/png" } }, state)(m, p);
      if (r !== undefined) return r;
      if (String(p?.expression).includes("OffscreenCanvas")) return { exceptionDetails: { exception: { description: "EncodingError" } } };
      return {};
    });
    fakeService({ tabs: [rec({ id: "t1" })], session: bad });
    await expect(runTool("browser_image", { url: "https://x.test/a.png" })).rejects.toMatchObject({ message: "Could not decode https://x.test/a.png (image/png): EncodingError" });
  });
});

describe("browser_download", () => {
  const imgs = {
    images: [{ src: "https://x.test/a/Beet.png" }, { src: "https://x.test/b/Beet.png" }, { src: "https://x.test/a/Beet.png" }, { src: "data:image/png;base64,AA" }],
    sprites: [{ sheet: "https://x.test/sheet.png" }],
  };

  function dl(resources: Resources, extra: Record<string, unknown> = {}) {
    const state = { streams: new Map<string, Buffer>() };
    const replies = resourceReplies(resources, state);
    return fakeSession((method, p) => {
      const r = replies(method, p);
      if (r !== undefined) return r;
      if (method !== "Runtime.evaluate") return {};
      const e = String(p.expression);
      if (e.includes("OffscreenCanvas")) return { result: { value: { data: Buffer.from("PNGDATA").toString("base64"), w: 2, h: 2 } } };
      const b = bodyOf(e);
      if (b.includes("kd.images(")) return evalValue(extra.images ?? imgs);
      if (b.includes("scrollIntoView")) return evalValue(extra.el ?? null);
      return evalValue(null);
    });
  }

  test("one url: named from the URL with the real extension under <downloads>/kedalion/<host>", async () => {
    const downloads = tmp();
    const s = dl({ "https://www.x.test/a/Beet.png": { bytes: WEBP, type: "image/png" } });
    fakeService({ tabs: [rec({ id: "t1", url: "https://www.x.test/" })], session: s, downloads });
    const r = (await runTool("browser_download", { url: "https://www.x.test/a/Beet.png" })) as string;
    const dir = join(downloads, "kedalion", "x.test");
    expect(r).toBe(`1 of 1 saved in ${dir}\nsaved Beet.webp (image/webp, 14 B)`);
    expect(readFileSync(join(dir, "Beet.webp")).equals(WEBP)).toBe(true);
    expect(readdirSync(dir).some((f) => f.endsWith(".kd-tmp"))).toBe(false);
  });

  test("images=true saves sheets and images once each, clashes get -2, failures are listed", async () => {
    const downloads = tmp();
    const s = dl({
      "https://x.test/sheet.png": { bytes: PNG, type: "image/png" },
      "https://x.test/a/Beet.png": { bytes: PNG, type: "image/png" },
      "https://x.test/b/Beet.png": { bytes: PNG, type: "image/png" },
    });
    fakeService({ tabs: [rec({ id: "t1", url: "https://x.test/" })], session: s, downloads });
    const r = (await runTool("browser_download", { images: true })) as string;
    const dir = join(downloads, "kedalion", "x.test");
    expect(r.split("\n")[0]).toBe(`3 of 3 saved in ${dir}`);
    expect(readdirSync(dir).sort()).toEqual(["Beet-2.png", "Beet.png", "sheet.png"].sort());
    const s2 = dl({}, { images: { images: [{ src: "https://x.test/missing.png" }], sprites: [] } });
    fakeService({ tabs: [rec({ id: "t1", url: "https://x.test/" })], session: s2, downloads });
    const failed = (await runTool("browser_download", { images: true, dir: join(downloads, "o") })) as string;
    expect(failed).toContain("0 of 1 saved");
    expect(failed).toContain("FAILED https://x.test/missing.png:");
  });

  test("png=true converts non-PNG, non-SVG images; limit cuts the list", async () => {
    const downloads = tmp();
    const s = dl({ "https://x.test/sheet.png": { bytes: WEBP, type: "image/webp" }, "https://x.test/a/Beet.png": { bytes: PNG, type: "image/png" } });
    fakeService({ tabs: [rec({ id: "t1", url: "https://x.test/" })], session: s, downloads });
    const r = (await runTool("browser_download", { images: true, png: true, limit: 1 })) as string;
    const dir = join(downloads, "kedalion", "x.test");
    expect(r).toContain("1 of 1 saved");
    expect(r).toContain("(2 more not saved; raise limit)");
    expect(r).toContain("saved sheet.png (image/png, 7 B)");
    expect(readFileSync(join(dir, "sheet.png"), "utf8")).toBe("PNGDATA");
  });

  test("errors: nothing asked, relative dir, no images", async () => {
    fakeService({ tabs: [rec({ id: "t1", url: "https://x.test/" })], session: dl({}, { images: { images: [], sprites: [] } }), downloads: tmp() });
    await expect(runTool("browser_download", {})).rejects.toMatchObject({ code: "invalid_args", message: "Pass url, ref, selector or images=true." });
    await expect(runTool("browser_download", { url: "https://x.test/a.png", dir: "rel" })).rejects.toMatchObject({ code: "invalid_args", message: "Pass an absolute path, not rel" });
    await expect(runTool("browser_download", { images: true })).rejects.toMatchObject({
      code: "not_found",
      message: "No images found; try main=false or loadLazy with browser_snapshot first.",
    });
  });

  test("the profile-wide warning is appended on its own line", async () => {
    const s = dl({ "https://x.test/a.png": { bytes: PNG, type: "image/png" } });
    fakeService({ tabs: [rec({ id: "t1", url: "https://x.test/" })], session: s }, WARNING);
    const r = (await runTool("browser_download", { url: "https://x.test/a.png", dir: join(tmp(), "o") })) as string;
    expect(r.endsWith(`\n${WARNING}`)).toBe(true);
  });

  test("an img ref saves its source", async () => {
    const downloads = tmp();
    const s = dl({ "https://x.test/real.png": { bytes: PNG, type: "image/png" } }, { el: { tag: "IMG", src: "https://x.test/real.png", desc: "<img>" } });
    fakeService({ tabs: [rec({ id: "t1", url: "https://x.test/" })], session: s, downloads });
    const r = (await runTool("browser_download", { ref: "e2", dir: join(downloads, "o") })) as string;
    expect(r).toContain("1 of 1 saved");
    expect(existsSync(join(downloads, "o", "real.png"))).toBe(true);
  });
});
