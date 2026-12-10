import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NetworkDetail, NetworkEntry } from "@kedalion/cdp";
import { buildHar, harTimings, writeHar } from "../../src/events/har";

const roots: string[] = [];
afterEach(() => {
  for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true });
});

const entry = (o: Partial<NetworkEntry>): NetworkEntry => ({ id: 1, requestId: "r", method: "GET", url: "https://h.test/p?a=1&b=two", size: 10, done: true, ...o });

test("builds a HAR 1.2 entry", () => {
  const e = entry({ status: 302, mime: "text/html", protocol: "h2", timing: 120, startedAt: 0, resourceTiming: { dnsStart: 0, dnsEnd: 5, connectStart: 5, connectEnd: 25, sslStart: 10, sslEnd: 25, sendStart: 26, sendEnd: 27, receiveHeadersEnd: 100 } });
  const d: NetworkDetail = { requestHeaders: { "Content-Type": "application/json" }, responseHeaders: { location: "/next" }, postData: "{}", body: "QQ==", base64: true };
  const har = buildHar([e], new Map([[1, d]])) as any;
  expect(har.log.version).toBe("1.2");
  expect(har.log.creator).toEqual({ name: "Kedalion", version: "1" });
  const x = har.log.entries[0];
  expect(x.startedDateTime).toBe("1970-01-01T00:00:00.000Z");
  expect(x.request.httpVersion).toBe("HTTP/2.0");
  expect(x.request.queryString).toEqual([
    { name: "a", value: "1" },
    { name: "b", value: "two" },
  ]);
  expect(x.request.postData).toEqual({ mimeType: "application/json", text: "{}" });
  expect(x.request.cookies).toEqual([]);
  expect(x.response.redirectURL).toBe("/next");
  expect(x.response.content).toEqual({ size: 10, mimeType: "text/html", text: "QQ==", encoding: "base64" });
  expect(x.timings).toEqual({ blocked: -1, dns: 5, connect: 5, ssl: 15, send: 1, wait: 73, receive: 20 });
});

test("failed requests have status 0 and the failure as statusText; missing timing is all wait", () => {
  const har = buildHar([entry({ failed: "net::ERR_FAILED", status: 200, timing: 50, protocol: "http/1.1" })], new Map()) as any;
  const x = har.log.entries[0];
  expect(x.response.status).toBe(0);
  expect(x.response.statusText).toBe("net::ERR_FAILED");
  expect(x.request.httpVersion).toBe("HTTP/1.1");
  expect(x.timings).toEqual({ send: 0, wait: 50, receive: 0 });
  expect(harTimings(undefined, 7)).toEqual({ send: 0, wait: 7, receive: 0 });
});

test("writeHar names the file, adds (n) on a clash and leaves no temp file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kd-har-"));
  roots.push(dir);
  const now = new Date(2026, 11, 10, 17, 59, 3);
  const opts = { entries: [entry({})], details: new Map<number, NetworkDetail>(), host: "h.test", dir, now };
  const a = await writeHar(opts);
  const b = await writeHar(opts);
  expect(a.path).toBe(join(dir, "kedalion-h.test-20261210-175903.har"));
  expect(b.path).toBe(join(dir, "kedalion-h.test-20261210-175903 (2).har"));
  expect(a.count).toBe(1);
  expect(existsSync(b.path)).toBe(true);
  expect(JSON.parse(readFileSync(a.path, "utf8")).log.entries).toHaveLength(1);
  expect(readdirSync(dir).filter((f) => f.endsWith(".kd-tmp"))).toEqual([]);
});
