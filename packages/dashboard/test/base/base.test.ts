import { describe, expect, test } from "bun:test";
import { buildConfigSchema } from "@kedalion/contract";
import { openDb } from "@kedalion/platform/sqlite";
import {
  cleanConfig,
  dashboardMigrations,
  dashboardSettings,
  isHttpUrl,
  joinColumns,
  notifyField,
  readDashboardSettings,
  readLimited,
  sourceError,
  sourceFetch,
  splitColumns,
  ticketPatternField,
  toolMissing,
} from "../../src/ext/g3";
import { DASHBOARD_TABLES, type PanelField } from "../../src/types";

const ctx = (fetch: (url: string, init?: RequestInit) => Response | Promise<Response>, signal = new AbortController().signal, now = 1_000_000) => ({
  fetch: (async (u: string, i?: RequestInit) => fetch(u, i)) as unknown as typeof globalThis.fetch,
  signal,
  now: () => now,
});

describe("errors", () => {
  test("kinds and codes", () => {
    expect(sourceError("auth", "x")).toMatchObject({ kind: "forbidden", code: "source-auth" });
    expect(sourceError("not-configured", "x").kind).toBe("invalid");
    expect(sourceError("rate-limited", "x").kind).toBe("internal");
    expect(toolMissing("gh")).toMatchObject({ kind: "invalid", code: "source-tool-missing", message: "A required tool is not installed: gh." });
  });

  test("sourceFetch returns ok and 304", async () => {
    expect((await sourceFetch(ctx(() => new Response("{}")), "http://x")).ok).toBe(true);
    expect((await sourceFetch(ctx(() => new Response(null, { status: 304 })), "http://x")).status).toBe(304);
  });

  test("network failure is offline", async () => {
    const c = ctx(() => {
      throw new TypeError("down");
    });
    await expect(sourceFetch(c, "http://x")).rejects.toMatchObject({ code: "source-offline", message: "The service is not reachable." });
  });

  test("status codes", async () => {
    const at = (status: number, headers: Record<string, string> = {}) => sourceFetch(ctx(() => new Response("no", { status, headers })), "http://x");
    await expect(at(401)).rejects.toMatchObject({ code: "source-auth", message: "The service answered 401." });
    await expect(at(500)).rejects.toMatchObject({ code: "source-upstream" });
    await expect(at(403, { "x-ratelimit-remaining": "0" })).rejects.toMatchObject({ code: "source-rate-limited" });
  });

  test("retryAfterMs from retry-after seconds, date and ratelimit reset", async () => {
    const run = (headers: Record<string, string>) => sourceFetch(ctx(() => new Response("", { status: 429, headers }), undefined, 1_000_000), "http://x").catch((e) => e);
    expect((await run({ "retry-after": "30" })).params).toEqual({ retryAfterMs: 30_000 });
    expect((await run({ "x-ratelimit-reset": "1060" })).params).toEqual({ retryAfterMs: 60_000 });
    const date = new Date(1_000_000 + 5000).toUTCString();
    expect((await run({ "retry-after": date })).params.retryAfterMs).toBeLessThanOrEqual(5000);
    expect((await run({})).params).toEqual({});
  });

  test("aborts pass through and init.signal wins", async () => {
    const ac = new AbortController();
    ac.abort();
    const c = ctx((_u, init) => {
      expect(init?.signal).toBe(ac.signal);
      throw new DOMException("aborted", "AbortError");
    });
    await expect(sourceFetch(c, "http://x", { signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  test("readLimited truncates and refuses declared size", async () => {
    expect(await readLimited(new Response("hello"), 100)).toEqual({ text: "hello", truncated: false });
    expect(await readLimited(new Response("hello world"), 5)).toEqual({ text: "hello", truncated: true });
    const big = new Response("x", { headers: { "content-length": "500" } });
    expect(await readLimited(big, 100)).toEqual({ text: "", truncated: true });
  });
});

describe("columns", () => {
  test("splitColumns", () => {
    expect(splitColumns("ctx ns api\n\n  c2   n2   web  ", 3)).toEqual([["ctx", "ns", "api"], ["c2", "n2", "web"]]);
    expect(splitColumns("ctx ns", 3)).toEqual([["ctx", "ns", ""]]);
    expect(splitColumns("ctx ns a b", 3)).toEqual([["ctx", "ns", "a b"]]);
    expect(splitColumns("EUR>BRL, USD>BRL", 2, { join: ">", separator: ", " })).toEqual([["EUR", "BRL"], ["USD", "BRL"]]);
  });
  test("joinColumns", () => {
    expect(joinColumns([["ctx", "ns", "api"], ["c2", "", "x"]])).toBe("ctx ns api");
    expect(joinColumns([["EUR", "BRL"], ["USD", "BRL"]], { join: ">", separator: ", " })).toBe("EUR>BRL, USD>BRL");
    expect(joinColumns([["a b", "c"]])).toBe("ab c");
  });
  test("isHttpUrl", () => {
    expect(isHttpUrl("https://example.com/a.ics")).toBe(true);
    expect(isHttpUrl("webcal://example.com")).toBe(false);
    expect(isHttpUrl("example.com")).toBe(false);
  });
});

describe("cleanConfig", () => {
  const f = (over: Partial<PanelField> & Pick<PanelField, "key" | "type">): PanelField => ({ default: "", ...over });

  test("returns every field key and no other, never throws", () => {
    const fields = [f({ key: "a", type: "string", default: "d" }), f({ key: "n", type: "number", default: 1 })];
    expect(cleanConfig(fields, { a: "x", extra: 1 })).toEqual({ a: "x", n: 1 });
    for (const raw of [null, undefined, 5, "s", [], () => 1]) expect(cleanConfig(fields, raw)).toEqual({ a: "d", n: 1 });
  });

  test("string and text lengths", () => {
    expect(cleanConfig([f({ key: "s", type: "string", default: "d" })], { s: "x".repeat(201) })).toEqual({ s: "d" });
    expect(cleanConfig([f({ key: "s", type: "string", default: "d" })], { s: "x".repeat(200) }).s).toHaveLength(200);
    expect(cleanConfig([f({ key: "t", type: "text", default: "d" })], { t: "x".repeat(4000) }).t).toHaveLength(4000);
    expect(cleanConfig([f({ key: "t", type: "text", default: "d" })], { t: "x".repeat(4001) })).toEqual({ t: "d" });
    expect(cleanConfig([f({ key: "s", type: "string", default: "d", maxLength: 3 })], { s: 5 })).toEqual({ s: "d" });
  });

  test("boolean and enum", () => {
    expect(cleanConfig([f({ key: "b", type: "boolean", default: true })], { b: "no" })).toEqual({ b: true });
    expect(cleanConfig([f({ key: "b", type: "boolean", default: true })], { b: false })).toEqual({ b: false });
    const e = f({ key: "e", type: "enum", default: "a", values: ["a", "b", 3] });
    expect(cleanConfig([e], { e: "b" })).toEqual({ e: "b" });
    expect(cleanConfig([e], { e: 3 })).toEqual({ e: 3 });
    expect(cleanConfig([e], { e: "z" })).toEqual({ e: "a" });
  });

  test("number clamp, integer, non-finite", () => {
    const n = f({ key: "n", type: "number", default: 5, min: 1, max: 10, integer: true });
    expect(cleanConfig([n], { n: 99 })).toEqual({ n: 10 });
    expect(cleanConfig([n], { n: -4 })).toEqual({ n: 1 });
    expect(cleanConfig([n], { n: 2.6 })).toEqual({ n: 3 });
    expect(cleanConfig([n], { n: "7" })).toEqual({ n: 5 });
    expect(cleanConfig([n], { n: Number.NaN })).toEqual({ n: 5 });
  });

  test("list keeps only values, deduped", () => {
    const l = f({ key: "l", type: "list", default: [], values: ["a", "b"] });
    expect(cleanConfig([l], { l: ["a", "z", "a", 4, "b"] })).toEqual({ l: ["a", "b"] });
    expect(cleanConfig([l], { l: "a" })).toEqual({ l: [] });
    expect(cleanConfig([f({ key: "l", type: "list", default: ["q"] })], { l: ["x", "x"] })).toEqual({ l: ["x"] });
  });

  test("labels accept a string, max 20 x 100", () => {
    const l = f({ key: "l", type: "labels", default: [] });
    expect(cleanConfig([l], { l: "bug" })).toEqual({ l: ["bug"] });
    expect(cleanConfig([l], { l: [" a ", "a", "", "x".repeat(101), "b", 3] })).toEqual({ l: ["a", "b"] });
    const many = Array.from({ length: 30 }, (_, i) => `l${i}`);
    expect((cleanConfig([l], { l: many }).l as string[]).length).toBe(20);
    expect((cleanConfig([l], { l: ["x".repeat(100)] }).l as string[])[0]).toHaveLength(100);
  });

  test("date", () => {
    const d = f({ key: "d", type: "date", default: "" });
    expect(cleanConfig([d], { d: "2026-12-11" })).toEqual({ d: "2026-12-11" });
    expect(cleanConfig([d], { d: "2026-02-30" })).toEqual({ d: "" });
    expect(cleanConfig([d], { d: "11/12/2026" })).toEqual({ d: "" });
    expect(cleanConfig([d], { d: 5 })).toEqual({ d: "" });
  });

  test("aliases feed an absent key", () => {
    const s = f({ key: "new", type: "string", default: "d", aliases: ["old1", "old2"] });
    expect(cleanConfig([s], { old2: "b", old1: "a" })).toEqual({ new: "a" });
    expect(cleanConfig([s], { new: "n", old1: "a" })).toEqual({ new: "n" });
  });

  test("regex and http-url formats", () => {
    const r = f({ key: "r", type: "string", default: "ok", format: "regex" });
    expect(cleanConfig([r], { r: "(" })).toEqual({ r: "ok" });
    expect(cleanConfig([r], { r: "a+" })).toEqual({ r: "a+" });
    const u = f({ key: "u", type: "string", default: "", format: "http-url" });
    expect(cleanConfig([u], { u: "ftp://x" })).toEqual({ u: "" });
    expect(cleanConfig([u], { u: "https://x.test" })).toEqual({ u: "https://x.test" });
  });

  test("secret keeps only a vault ref", () => {
    const s = f({ key: "k", type: "string", default: "", secret: true });
    expect(cleanConfig([s], { k: { $vault: "dashboardPanels:l:i:k", more: 1 } })).toEqual({ k: { $vault: "dashboardPanels:l:i:k" } });
    expect(cleanConfig([s], { k: "plain" })).toEqual({ k: "" });
    expect(cleanConfig([s], { k: { $vault: "bad ref" } })).toEqual({ k: "" });
    expect(cleanConfig([s], { k: { $vault: 5 } })).toEqual({ k: "" });
    expect(cleanConfig([s], {})).toEqual({ k: "" });
  });

  test("field helpers", () => {
    expect(notifyField(true, ["n"])).toEqual({ key: "notify", type: "boolean", default: true, aliases: ["n"] });
    expect(notifyField(false)).toEqual({ key: "notify", type: "boolean", default: false });
    const t = ticketPatternField();
    expect(cleanConfig([t], { ticketPattern: "(" }).ticketPattern).toBe("[A-Z][A-Z0-9]+-\\d+");
    expect(cleanConfig([t], { ticketPattern: "x".repeat(201) }).ticketPattern).toBe("[A-Z][A-Z0-9]+-\\d+");
  });
});

describe("migration", () => {
  test("creates the tables, example template and is idempotent", () => {
    const db = openDb(":memory:");
    const [m] = dashboardMigrations();
    expect(m?.owner).toBe("dashboard");
    m?.up(db);
    m?.up(db);
    const names = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
    for (const t of DASHBOARD_TABLES) expect(names).toContain(t);
    const rows = db.all<{ id: string; name: string; body: string }>("SELECT id, name, body FROM note_template");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe("example");
    expect(rows[0]?.body).toContain("{{key}}");
    db.run("INSERT INTO tracked_pr (owner, repo, number, position) VALUES ('a', 'b', 1, 0)", []);
    expect(() => db.run("INSERT INTO tracked_pr (owner, repo, number, position) VALUES ('a', 'b', 1, 1)", [])).toThrow();
    db.run("INSERT INTO dashboard_layout (id, kind, name, position, active, body) VALUES ('x', 'layout', 'n', 0, 1, '{}')", []);
    db.run("INSERT INTO dashboard_layout (id, kind, name, position, active, body) VALUES ('x', 'preset', 'n', 0, 0, '{}')", []);
    db.close();
  });
});

describe("settings", () => {
  const schema = () => buildConfigSchema(dashboardSettings());

  test("defaults", () => {
    const s = readDashboardSettings({});
    expect(s.tickets.columns).toEqual(["Open", "In Progress", "In Review", "In Test", "Ready to Merge", "Done"]);
    expect(s.tickets.autoMoveColumns).toEqual({ openPr: "In Review", readyToMerge: "", merged: "Done" });
    expect(s.endpoints.fxDaily).toBe("https://api.frankfurter.app");
    expect(s.spellcheck.server).toBe("");
    expect(s.github.keepApprovalsRepos).toEqual([]);
    expect(readDashboardSettings(null as never)).toEqual(s);
    expect(readDashboardSettings({ dashboard: 5 })).toEqual(s);
  });

  test("schema defaults", () => {
    const r = schema().safeParse({});
    expect(r.success).toBe(true);
    if (r.success) {
      const d = (r.data as Record<string, any>).dashboard;
      expect(d.tickets.columns).toEqual(["Open", "In Progress", "In Review", "In Test", "Ready to Merge", "Done"]);
      expect(d.tickets.autoMoveColumns.merged).toBe("Done");
      expect(d.endpoints.fxLive).toBe("https://api.twelvedata.com");
    }
  });

  test("schema rejects bad URLs and columns", () => {
    const bad = (dashboard: unknown) => schema().safeParse({ dashboard });
    const r = bad({ endpoints: { fxDaily: "nope" } });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain("Enter a valid http(s) address.");
    expect(bad({ spellcheck: { server: "" } }).success).toBe(true);
    expect(bad({ spellcheck: { server: "ftp://x" } }).success).toBe(false);
    expect(bad({ tickets: { columns: ["Only"] } }).success).toBe(false);
    expect(bad({ tickets: { columns: Array.from({ length: 13 }, (_, i) => `c${i}`) } }).success).toBe(false);
    expect(bad({ tickets: { columns: ["A", "a"] } }).success).toBe(false);
    expect(bad({ tickets: { columns: ["A", ""] } }).success).toBe(false);
    expect(bad({ tickets: { columns: ["A", "x".repeat(41)] } }).success).toBe(false);
    expect(bad({ tickets: { columns: ["A", "B"] } }).success).toBe(true);
  });

  test("read falls back per field and strips trailing slashes", () => {
    const s = readDashboardSettings({
      dashboard: {
        endpoints: { fxDaily: "https://fx.example/", fxLive: "bad", weatherGeocode: 5 },
        tickets: { columns: ["A"], referencePattern: "(", referenceLabel: "Change", jiraStatusMap: { Done: "Done", x: 1 } },
        github: { policyCheckPattern: "(", botLogin: "bot", keepApprovalsRepos: ["a/b", 3] },
        spellcheck: { server: "http://lt.local:8010//" },
      },
    });
    expect(s.endpoints.fxDaily).toBe("https://fx.example");
    expect(s.endpoints.fxLive).toBe("https://api.twelvedata.com");
    expect(s.endpoints.weatherGeocode).toBe("https://geocoding-api.open-meteo.com/v1");
    expect(s.tickets.columns).toEqual(["Open", "In Progress", "In Review", "In Test", "Ready to Merge", "Done"]);
    expect(s.tickets.referencePattern).toBe("");
    expect(s.tickets.referenceLabel).toBe("Change");
    expect(s.tickets.jiraStatusMap).toEqual({ Done: "Done" });
    expect(s.github.policyCheckPattern).toBe("policy-bot");
    expect(s.github.botLogin).toBe("bot");
    expect(s.github.keepApprovalsRepos).toEqual(["a/b"]);
    expect(s.spellcheck.server).toBe("http://lt.local:8010");
  });
});
