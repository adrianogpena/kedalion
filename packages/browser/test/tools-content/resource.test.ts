import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchResource, fileNameFor, sniffMime, toPng, uniqueFile } from "../../src/ext/g11";
import { fakeSession, PNG, resourceReplies, tmp, WEBP } from "./helpers";

describe("sniffMime and fileNameFor", () => {
  test("real type wins over the name", () => {
    expect(sniffMime(PNG)).toBe("image/png");
    expect(sniffMime(WEBP)).toBe("image/webp");
    expect(sniffMime(Buffer.from("<svg xmlns='x'/>"))).toBe("image/svg+xml");
    expect(sniffMime(Buffer.from("hello"))).toBeUndefined();
    expect(fileNameFor("https://x.test/a/Beet.png", "image/webp")).toBe("Beet.webp");
    expect(fileNameFor("https://x.test/a/Beet.png", "image/png")).toBe("Beet.png");
    expect(fileNameFor("https://x.test/a/pic.jpeg", "image/jpeg")).toBe("pic.jpeg");
  });

  test("the last file-like segment names it; unsafe chars become _", () => {
    expect(fileNameFor("https://x.test/w/Beet.png/revision/latest?cb=1", "image/png")).toBe("Beet.png");
    expect(fileNameFor("https://x.test/a%3Fb.png", "image/png")).toBe("a_b.png");
    expect(fileNameFor("https://x.test/", "image/gif")).toBe("x.test.gif");
    expect(fileNameFor(`https://x.test/${"a".repeat(200)}.png`, "image/png").length).toBeLessThanOrEqual(124);
  });

  test("uniqueFile numbers clashes on disk and in the taken set", () => {
    const dir = tmp();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.png"), "x");
    const taken = new Set<string>();
    expect(uniqueFile(dir, "a.png", taken)).toBe(join(dir, "a-2.png"));
    expect(uniqueFile(dir, "a.png", taken)).toBe(join(dir, "a-3.png"));
    expect(uniqueFile(dir, "b.png", taken)).toBe(join(dir, "b.png"));
  });
});

describe("fetchResource", () => {
  test("reads the stream through the page session and sniffs the type", async () => {
    const state = { streams: new Map<string, Buffer>() };
    const replies = resourceReplies({ "https://x.test/a.png": { bytes: WEBP, type: "image/png" } }, state);
    const s = fakeSession((m, p) => replies(m, p) ?? {});
    const r = await fetchResource(s, "https://x.test/a.png");
    expect(r.mime).toBe("image/webp");
    expect(Buffer.from(r.bytes).equals(WEBP)).toBe(true);
    const load = s.calls.find((c) => c.method === "Network.loadNetworkResource")!;
    expect(load.params).toMatchObject({ frameId: "F1", options: { includeCredentials: true } });
  });

  test("HTTP errors and the size limit are errors", async () => {
    const state = { streams: new Map<string, Buffer>() };
    const replies = resourceReplies({ "https://x.test/gone": { bytes: Buffer.from("no"), status: 404 }, "https://x.test/big": { bytes: Buffer.alloc(5000), type: "image/png" } }, state);
    const s = fakeSession((m, p) => replies(m, p) ?? {});
    await expect(fetchResource(s, "https://x.test/gone")).rejects.toThrow("HTTP 404");
    await expect(fetchResource(s, "https://x.test/big", { maxBytes: 1000 })).rejects.toThrow("larger than");
  });

  test("falls back to a fetch in the page", async () => {
    const s = fakeSession((m, p) => {
      if (m === "Network.loadNetworkResource") return { resource: { success: false, netErrorName: "net::ERR_BLOCKED" } };
      if (m === "Runtime.evaluate" && String(p.expression).startsWith("fetch(")) return { result: { value: { type: "image/png", status: 200, data: PNG.toString("base64") } } };
      return {};
    });
    const r = await fetchResource(s, "https://x.test/a.png");
    expect(r.mime).toBe("image/png");
    expect(r.bytes.length).toBe(PNG.length);
  });

  test("both paths failing name both errors", async () => {
    const s = fakeSession((m) => {
      if (m === "Network.loadNetworkResource") return { resource: { success: false, netErrorName: "net::ERR_BLOCKED" } };
      if (m === "Runtime.evaluate") return { exceptionDetails: { exception: { description: "Error: HTTP 403" } } };
      return {};
    });
    await expect(fetchResource(s, "https://x.test/a.png")).rejects.toThrow("net::ERR_BLOCKED; page fetch: Error: HTTP 403");
  });
});

describe("toPng", () => {
  test("returns the data and size, or the page's error", async () => {
    const ok = fakeSession((m) => (m === "Runtime.evaluate" ? { result: { value: { data: "QUJD", w: 128, h: 64 } } } : {}));
    expect(await toPng(ok, PNG, 128, 1600)).toEqual({ data: "QUJD", w: 128, h: 64 });
    expect(String(ok.calls[0]!.params.expression)).toContain("128 / Math.max");
    const bad = fakeSession(() => ({ exceptionDetails: { exception: { description: "EncodingError: bad" } } }));
    expect(await toPng(bad, PNG)).toEqual({ error: "EncodingError: bad" });
  });
});
