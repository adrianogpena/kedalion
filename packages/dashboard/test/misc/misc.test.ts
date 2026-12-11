import { beforeEach, describe, expect, test } from "bun:test";
import { AppError } from "@kedalion/contract";
import type { HttpRequest, HttpResponseInfo, SendOptions } from "@kedalion/http";
import { cleanConfig } from "../../src/ext/g3";
import { barTone, healthTone, miscKinds, miscSources, parseHeaderLines, parseLinks, resetHealthState } from "../../src/ext/g15";
import { createTestSourceCtx } from "../../src/testing";
import type { DashboardSource } from "../../src/types";

const info = (status: number, over: Partial<HttpResponseInfo> = {}): HttpResponseInfo => ({
  id: "",
  status,
  statusText: "",
  url: "",
  redirected: false,
  headers: [],
  ms: 12,
  totalMs: 12,
  size: 0,
  truncated: false,
  contentType: "application/json",
  fileName: "",
  ...over,
});

type Handler = (request: HttpRequest, opts: SendOptions) => HttpResponseInfo | Promise<HttpResponseInfo>;

function setup(handler: Handler) {
  const calls: { request: HttpRequest; opts: SendOptions }[] = [];
  const sources = miscSources({
    send: async (request, opts) => {
      calls.push({ request, opts });
      return handler(request, opts);
    },
  });
  const source = (id: string): DashboardSource => sources.find((s) => s.id === id)!;
  const config = (id: string, over: Record<string, unknown>) => cleanConfig(source(id).fields, over);
  return { calls, source, config };
}

describe("parseLinks", () => {
  test("parses label and url, skipping blanks and comments", () => {
    const text = "GitHub | https://github.com\n\n# note\nDocs|https://example.com/a?b=1";
    expect(parseLinks(text)).toEqual([
      { label: "GitHub", url: "https://github.com" },
      { label: "Docs", url: "https://example.com/a?b=1" },
    ]);
  });

  test("a bare url labels itself and non-http urls are dropped", () => {
    expect(parseLinks("https://a.dev\nBad | javascript:alert(1)\nFile | file:///c:/x")).toEqual([{ label: "https://a.dev", url: "https://a.dev" }]);
  });

  test("splits at the last bar and respects max", () => {
    expect(parseLinks("a | b | https://x.io").map((i) => i.label)).toEqual(["a | b"]);
    expect(parseLinks("a | http://a.io\nb | http://b.io\nc | http://c.io", 2).map((i) => i.label)).toEqual(["a", "b"]);
  });

  test("templates only when allowed", () => {
    expect(parseLinks("{{base}}/health")).toEqual([]);
    expect(parseLinks("API | {{base}}/health\n{{other}}", Infinity, true)).toEqual([
      { label: "API", url: "{{base}}/health" },
      { label: "{{other}}", url: "{{other}}" },
    ]);
  });

  test("header lines", () => {
    expect(parseHeaderLines("Accept: text/plain\nbad line\n: x\nX-Key:  a: b ")).toEqual([
      ["Accept", "text/plain"],
      ["X-Key", "a: b"],
    ]);
  });
});

describe("url-health", () => {
  beforeEach(() => resetHealthState());

  test("checks each url without redirects or body, with the environment", async () => {
    const t = setup(() => info(200));
    const s = t.source("url-health");
    const ctx = createTestSourceCtx();
    const urls = "Home | https://a.test\n{{base}}/ready\n# x\nbad";
    const results = await s.fetch!(t.config("url-health", { urls, environment: "env1", headers: "X-Key: {{key}}", insecure: true, timeoutMs: 3000 }), ctx);
    expect(results.map((r: { url: string; label: string }) => [r.label, r.url])).toEqual([
      ["Home", "https://a.test"],
      ["{{base}}/ready", "{{base}}/ready"],
    ]);
    const call = t.calls[0]!;
    expect(call.request).toMatchObject({ method: "GET", followRedirects: false, insecure: true, timeoutMs: 3000, headers: [["X-Key", "{{key}}"]] });
    expect(call.opts).toMatchObject({ client: "ui", environment: "env1", keepBody: false, log: false, maxBytes: 0 });
    expect(s.usesEnvironment).toBe(true);
    expect(s.notifies).toBe(true);
  });

  test("ttl is refreshMin x 60 s", () => {
    const s = setup(() => info(200)).source("url-health");
    expect((s.ttl as (c: { refreshMin: number }) => number)({ refreshMin: 15 })).toBe(900_000);
  });

  test("ok is 200-399; the error map", async () => {
    const t = setup((req) => {
      if (req.url.includes("301")) return info(301);
      if (req.url.includes("500")) return info(500);
      const code = req.url.includes("bad") ? "badUrl" : req.url.includes("slow") ? "httpTimeout" : "httpFailed";
      throw new AppError("internal", code, "x");
    });
    const s = t.source("url-health");
    const urls = ["https://301.t", "https://500.t", "https://bad.t", "https://slow.t", "https://down.t"].join("\n");
    const results = await s.fetch!(t.config("url-health", { urls, notify: false }), createTestSourceCtx());
    expect(results.map((r: { ok: boolean; status: number; error?: string }) => [r.ok, r.status, r.error])).toEqual([
      [true, 301, undefined],
      [false, 500, undefined],
      [false, 0, "invalid"],
      [false, 0, "timeout"],
      [false, 0, "network"],
    ]);
  });

  test.each(["unknownVariable", "unknownEnvironment", "secret_host_not_allowed", "own_origin_refused"])("%s is the panel's error", async (code) => {
    const t = setup(() => {
      throw new AppError("invalid", code, "refused");
    });
    await expect(t.source("url-health").fetch!(t.config("url-health", { urls: "https://a.test" }), createTestSourceCtx())).rejects.toMatchObject({ code });
  });

  test("goes down for the toast only at the second failure in a row", async () => {
    let status = 200;
    const t = setup(() => info(status));
    const s = t.source("url-health");
    const ctx = createTestSourceCtx({ key: "health-1" });
    const config = t.config("url-health", { urls: "Site | https://a.test" });
    await s.fetch!(config, ctx);
    status = 500;
    const shown = await s.fetch!(config, ctx);
    expect(shown[0].ok).toBe(false);
    expect(ctx.toasts).toHaveLength(0);
    await s.fetch!(config, ctx);
    expect(ctx.toasts).toEqual([expect.objectContaining({ title: "URL health", body: "Site is down" })]);
    status = 200;
    await s.fetch!(config, ctx);
    expect(ctx.toasts[1]!.body).toBe("Site recovered");
  });

  test("a failure seen while seeding is recorded as down", async () => {
    let status = 500;
    const t = setup(() => info(status));
    const s = t.source("url-health");
    const ctx = createTestSourceCtx({ key: "health-2" });
    const config = t.config("url-health", { urls: "https://a.test" });
    await s.fetch!(config, ctx);
    await s.fetch!(config, ctx);
    expect(ctx.toasts).toHaveLength(0);
    status = 200;
    await s.fetch!(config, ctx);
    expect(ctx.toasts[0]!.body).toBe("https://a.test recovered");
  });

  test("tone", () => {
    expect(healthTone({ ok: true, latencyMs: 1999 })).toBe("ok");
    expect(healthTone({ ok: true, latencyMs: 2000 })).toBe("warn");
    expect(healthTone({ ok: false, latencyMs: 5 })).toBe("crit");
    expect(barTone(70)).toBe("ok");
    expect(barTone(71)).toBe("warn");
    expect(barTone(91)).toBe("crit");
  });

  test("results, toasts and keys hold the configured url, never the resolved one or a secret", async () => {
    const t = setup((req) => {
      if (req.url.startsWith("{{")) return info(200, { url: "https://secret-host.test/s3cret" });
      throw new Error("no");
    });
    const s = t.source("url-health");
    const ctx = createTestSourceCtx({ key: "health-3" });
    const config = t.config("url-health", { urls: "{{base}}/s", headers: "Authorization: Bearer {{token}}" });
    const results = await s.fetch!(config, ctx);
    await s.fetch!(config, ctx);
    const text = JSON.stringify([results, ctx.toasts, ctx.partials]);
    expect(text).toContain("{{base}}/s");
    expect(text).not.toContain("s3cret");
    expect(text).not.toContain("Bearer");
  });
});

describe("json-metric", () => {
  const body = (value: unknown, over: Partial<HttpResponseInfo> = {}) => info(200, { text: JSON.stringify(value), ...over });
  const run = (handler: Handler, over: Record<string, unknown>, ctx = createTestSourceCtx()) => {
    const t = setup(handler);
    return { t, result: t.source("json-metric").fetch!(t.config("json-metric", { url: "https://api.test/x", ...over }), ctx), ctx };
  };

  test("reads a number, a numeric string, or the raw value", async () => {
    expect(await run(() => body({ data: { items: [{ count: 42 }] } }), { path: "data.items[0].count" }).result).toEqual({ value: 42 });
    expect(await run(() => body({ n: "3.5" }), { path: "n" }).result).toEqual({ value: 3.5 });
    expect(await run(() => body({ s: "ok" }), { path: "s" }).result).toEqual({ value: undefined, raw: "ok" });
    expect(await run(() => body({ s: 1 }), { path: "missing" }).result).toEqual({ value: undefined });
    expect(await run(() => body({ n: 7 }), { path: "n.[x" }).result).toEqual({ value: undefined });
  });

  test("sends accept json, 10 s, a 1 MB cap and the request fields", async () => {
    const { t, result } = run(() => body({ n: 1 }), { path: "n", environment: "e", headers: "X-A: 1", insecure: true });
    await result;
    expect(t.calls[0]!.request).toMatchObject({ method: "GET", timeoutMs: 10_000, insecure: true });
    expect(t.calls[0]!.request.headers).toEqual([
      ["accept", "application/json"],
      ["X-A", "1"],
    ]);
    expect(t.calls[0]!.opts).toMatchObject({ client: "ui", environment: "e", keepBody: false, log: false, maxBytes: 1_000_000 });
  });

  test("error texts", async () => {
    await expect(run(() => body({}), { url: "" }).result).rejects.toMatchObject({ code: "source-not-configured", message: "The API value is not set up." });
    await expect(run(() => body({}), { url: "ftp://x.test" }).result).rejects.toMatchObject({ message: "Only http(s) URLs are allowed" });
    await expect(
      run(
        () => {
          throw new AppError("invalid", "badUrl", "x");
        },
        {},
      ).result,
    ).rejects.toMatchObject({ message: "Only http(s) URLs are allowed" });
    await expect(
      run(
        () => {
          throw new AppError("internal", "httpFailed", "boom");
        },
        {},
      ).result,
    ).rejects.toMatchObject({ message: "Could not fetch the URL" });
    await expect(run(() => info(503), {}).result).rejects.toMatchObject({ message: "The URL answered 503" });
    await expect(run(() => body({}, { truncated: true }), {}).result).rejects.toMatchObject({ message: "The response is too large" });
    await expect(run(() => info(200, { text: "<html>" }), {}).result).rejects.toMatchObject({ message: "The response is not JSON" });
  });

  test("unknown variable and refused host are the panel's error", async () => {
    for (const code of ["unknownVariable", "unknownEnvironment", "secret_host_not_allowed", "own_origin_refused"]) {
      await expect(
        run(
          () => {
            throw new AppError("invalid", code, "refused");
          },
          {},
        ).result,
      ).rejects.toMatchObject({ code });
    }
  });

  test("toasts only when notify is on: key value, name, unit", async () => {
    let n = 1;
    const t = setup(() => body({ n }));
    const s = t.source("json-metric");
    const ctx = createTestSourceCtx({ key: "metric-1" });
    const config = t.config("json-metric", { url: "{{base}}/m", path: "n", unit: "ms", notify: true });
    await s.fetch!(config, ctx);
    n = 2;
    await s.fetch!(config, ctx);
    expect(ctx.toasts).toEqual([expect.objectContaining({ title: "Metric changed", body: "n: 2 ms" })]);
    const quiet = createTestSourceCtx({ key: "metric-2" });
    const off = t.config("json-metric", { url: "https://a.test", path: "n" });
    await s.fetch!(off, quiet);
    n = 3;
    await s.fetch!(off, quiet);
    expect(quiet.toasts).toHaveLength(0);
  });

  test("the toast names the configured url, with no value text", async () => {
    let doc: unknown = { n: 1 };
    const t = setup(() => body(doc));
    const s = t.source("json-metric");
    const ctx = createTestSourceCtx({ key: "metric-3" });
    const config = t.config("json-metric", { url: "{{base}}/m", path: "gone", notify: true });
    await s.fetch!(config, ctx);
    doc = { gone: "x" };
    await s.fetch!(config, ctx);
    expect(ctx.toasts[0]!.body).toBe("gone: x");
    const unnamed = t.config("json-metric", { url: "{{base}}/m", path: "", notify: true });
    doc = { a: 1 };
    const c2 = createTestSourceCtx({ key: "metric-4" });
    await s.fetch!(unnamed, c2);
    doc = [1];
    await s.fetch!(unnamed, c2);
    expect(c2.toasts[0]!.body).toBe("{{base}}/m: [1]");
  });
});

describe("system", () => {
  test("polls every 10 s and returns stats", async () => {
    const s = setup(() => info(200)).source("system");
    expect(s.ttl).toBe(10_000);
    expect(s.minIntervalMs).toBe(10_000);
    const data = await s.fetch!({}, createTestSourceCtx());
    expect(data.cpu).toBeGreaterThanOrEqual(0);
    expect(data.cpu).toBeLessThanOrEqual(100);
    expect(data.memory.totalBytes).toBeGreaterThan(0);
    expect(data.uptimeSec).toBeGreaterThan(0);
    expect(data.disk === null || data.disk.totalBytes > 0).toBe(true);
  });
});

describe("rest-environments", () => {
  test("lists id and name, [] without a data store or on failure", async () => {
    const action = setup(() => info(200)).source("rest-environments").actions!["rest-environments"]!;
    const ctx = createTestSourceCtx();
    expect(await action(undefined, {}, ctx)).toEqual([]);
    ctx.mctx.fill({ stores: { data: { environments: { list: () => [{ id: "e1", name: "Dev", hosts: [], vars: [] }] } } as never } });
    expect(await action(undefined, {}, ctx)).toEqual([{ value: "e1", label: "Dev" }]);
    ctx.mctx.fill({
      stores: {
        data: {
          environments: {
            list: () => {
              throw new Error("x");
            },
          },
        } as never,
      },
    });
    expect(await action(undefined, {}, ctx)).toEqual([]);
  });
});

describe("misc kinds", () => {
  test("kinds, sizes and sources", () => {
    const kinds = Object.fromEntries(miscKinds().map((k) => [k.id, k]));
    expect(Object.keys(kinds).sort()).toEqual(["json-metric", "links", "notes", "notification-log", "system", "url-health"]);
    expect(kinds.links!.source).toBeUndefined();
    expect(kinds.notes!.size).toEqual({ w: 8, h: 12, minW: 2, minH: 4 });
    expect(kinds["notification-log"]!.source).toBeUndefined();
    expect(kinds["notification-log"]!.allowMultiple).toBe(false);
    expect(kinds.system!.allowMultiple).toBe(false);
    expect(kinds["url-health"]!.source).toBe("url-health");
    expect(kinds["json-metric"]!.fields.find((f) => f.key === "notify")!.default).toBe(false);
    expect(kinds["url-health"]!.fields.find((f) => f.key === "environment")!.options).toBe("rest-environments");
  });
});
