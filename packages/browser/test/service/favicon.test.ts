import { describe, expect, test } from "bun:test";
import type { CdpSession } from "@kedalion/cdp";
import { createFavicons } from "../../src/service/favicon";

const ICON = "data:image/png;base64,AAAA";

function session(reply: () => Promise<unknown>): CdpSession & { calls: { method: string; params: any }[] } {
  const calls: { method: string; params: any }[] = [];
  return {
    calls,
    async send(method: string, params?: any) {
      calls.push({ method, params });
      return reply();
    },
    on: () => () => {},
  } as unknown as CdpSession & { calls: { method: string; params: any }[] };
}

describe("favicons", () => {
  test("reads the icon through the page session and caches it per origin", async () => {
    const f = createFavicons();
    const s = session(async () => ({ result: { value: ICON } }));
    expect(f.get("https://a.test/x")).toBeUndefined();
    expect(await f.load("https://a.test/x", s)).toBe(true);
    expect(s.calls[0]!.method).toBe("Runtime.evaluate");
    expect(s.calls[0]!.params.awaitPromise).toBe(true);
    expect(f.get("https://a.test/other")).toBe(ICON);
    expect(await f.load("https://a.test/y", s)).toBe(false);
    expect(s.calls).toHaveLength(1);
    expect(f.get("https://b.test/")).toBeUndefined();
  });

  test("a failure, an exception, a non-data value or a too large icon leaves no favicon and is cached", async () => {
    const f = createFavicons({ maxBytes: 10 });
    const bad = [
      session(async () => {
        throw new Error("csp");
      }),
      session(async () => ({ exceptionDetails: {}, result: {} })),
      session(async () => ({ result: { value: null } })),
      session(async () => ({ result: { value: `data:image/png;base64,${"A".repeat(500)}` } })),
    ];
    for (const [i, s] of bad.entries()) {
      const url = `https://f${i}.test/`;
      expect(await f.load(url, s)).toBe(true);
      expect(f.get(url)).toBeUndefined();
      expect(await f.load(url, s)).toBe(false);
      expect(s.calls).toHaveLength(1);
    }
  });

  test("a failed origin is read again after five minutes", async () => {
    let time = 0;
    const f = createFavicons({ now: () => time });
    let value: string | null = null;
    const s = session(async () => ({ result: { value } }));
    await f.load("https://late.test/", s);
    time = 5 * 60_000 - 1;
    expect(await f.load("https://late.test/", s)).toBe(false);
    time += 1;
    value = ICON;
    expect(await f.load("https://late.test/", s)).toBe(true);
    expect(f.get("https://late.test/")).toBe(ICON);
  });

  test("a read that takes longer than the timeout gives no favicon", async () => {
    const f = createFavicons({ timeoutMs: 20 });
    const s = session(() => new Promise(() => {}));
    expect(await f.load("https://slow.test/", s)).toBe(true);
    expect(f.get("https://slow.test/")).toBeUndefined();
  });

  test("only http(s) pages are read", async () => {
    const f = createFavicons();
    const s = session(async () => ({ result: { value: ICON } }));
    expect(await f.load("about:blank", s)).toBe(false);
    expect(await f.load("file:///C:/a.html", s)).toBe(false);
    expect(s.calls).toHaveLength(0);
  });
});
