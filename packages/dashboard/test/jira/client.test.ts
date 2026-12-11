import { beforeEach, describe, expect, test } from "bun:test";
import { jiraInfo, jiraKinds, jiraProjectKeys, jiraSearchKeys, jiraSources, resetJiraCaches } from "../../src/ext/g9";
import { createTestSourceCtx, testConnection } from "../../src/testing";
import type { DashboardSource, ResolvedConnection } from "../../src/types";

const reply = (body: unknown, status = 200, statusText = "") => new Response(JSON.stringify(body), { status, statusText, headers: { "content-type": "application/json" } });
const notFound = () => reply({}, 404, "Not Found");
const badRequest = () => reply({}, 400, "Bad Request");
const issue = (key: string, status = "Open", category = "new", extra: Record<string, unknown> = {}) => ({
  key,
  fields: { summary: `s ${key}`, status: { name: status, statusCategory: { key: category } }, ...extra },
});

let n = 0;
const conn = (): ResolvedConnection => testConnection("jira", { id: `c${++n}`, baseUrl: `https://jira${n}.test` });
const source = (id: string): DashboardSource => jiraSources().find((s) => s.id === id)!;
const jqlOf = (init?: RequestInit): string => {
  if (init?.body) return String(JSON.parse(String(init.body)).jql ?? "");
  return "";
};
const keysOf = (jql: string): string[] => (/key in \((.*)\)/.exec(jql)?.[1] ?? "").split(",").filter(Boolean);

beforeEach(() => resetJiraCaches());

describe("search", () => {
  test("v3 falls back to v2 on a 404 and remembers it per base url", async () => {
    const c = conn();
    const ctx = createTestSourceCtx({
      connections: { jira: c },
      fetch: (url) => (url.includes("/rest/api/3/") ? notFound() : reply({ issues: [issue("A-1")], total: 1 })),
    });
    const s = source("jira-issues");
    const data = await s.fetch!({ jql: "x = 1", max: 5, columns: [] }, ctx);
    expect(data.issues.map((i: { key: string }) => i.key)).toEqual(["A-1"]);
    expect(ctx.requests.map((r) => new URL(r.url).pathname)).toEqual(["/rest/api/3/search/jql", "/rest/api/2/search"]);
    await s.fetch!({ jql: "x = 1", max: 5, columns: [] }, ctx);
    expect(ctx.requests.filter((r) => r.url.includes("/rest/api/3/"))).toHaveLength(1);
    expect(ctx.requests[0]!.init?.headers).toMatchObject({ Authorization: "Bearer tok" });
  });

  test("v3 pages with nextPageToken until isLast", async () => {
    const c = conn();
    let page = 0;
    const ctx = createTestSourceCtx({
      connections: { jira: c },
      fetch: () => reply(++page === 1 ? { issues: [issue("A-1")], nextPageToken: "t", isLast: false } : { issues: [issue("A-2")], isLast: true }),
    });
    const s = source("jira-issues");
    const data = await s.fetch!({ jql: "x", max: 5, columns: [] }, ctx);
    expect(data.issues).toHaveLength(2);
    expect(JSON.parse(String(ctx.requests[1]!.init!.body)).nextPageToken).toBe("t");
  });

  test("a blank jql is not configured", async () => {
    const ctx = createTestSourceCtx({ connections: { jira: conn() } });
    await expect(source("jira-issues").fetch!({ jql: "  ", max: 5, columns: [] }, ctx)).rejects.toMatchObject({ code: "source-not-configured", message: "The Jira search is not set up." });
    await expect(source("jira-count").fetch!({ jql: "", display: "number" }, ctx)).rejects.toMatchObject({ code: "source-not-configured" });
  });

  test("ttl is at least 60 s and follows refreshMin", () => {
    const ttl = source("jira-issues").ttl as (c: unknown, d: unknown) => number;
    expect(ttl({ refreshMin: 1 }, undefined)).toBe(60_000);
    expect(ttl({ refreshMin: 15 }, undefined)).toBe(900_000);
    expect(ttl({ refreshMin: "x" }, undefined)).toBe(300_000);
  });
});

describe("key search", () => {
  const router = (bad: string[]) => (url: string, init?: RequestInit) => {
    const jql = url.includes("/rest/api/3/") ? jqlOf(init) : (new URL(url).searchParams.get("jql") ?? "");
    const keys = keysOf(jql);
    if (keys.some((k) => bad.includes(k))) return badRequest();
    return reply({ issues: keys.map((k) => issue(k)), isLast: true, total: keys.length });
  };

  test("a 400 is halved down to the bad key, which is remembered and left out", async () => {
    const c = conn();
    const ctx = createTestSourceCtx({ connections: { jira: c }, fetch: router(["A-3"]) });
    const out = await jiraSearchKeys(ctx, c, ["A-1", "A-2", "A-3", "A-4"], ["summary"]);
    expect(out.map((i) => i.key).sort()).toEqual(["A-1", "A-2", "A-4"]);
    expect(ctx.requests.some((r) => r.url.includes("validateQuery=warn"))).toBe(true);
    const before = ctx.requests.length;
    const again = await jiraSearchKeys(ctx, c, ["A-1", "A-3"], ["summary"]);
    expect(again.map((i) => i.key)).toEqual(["A-1"]);
    for (const r of ctx.requests.slice(before)) expect(jqlOf(r.init) + decodeURIComponent(r.url)).not.toContain("A-3");
  });

  test("a remembered key is tried again after 10 minutes", async () => {
    const c = conn();
    let t = 1_000_000;
    const ctx = createTestSourceCtx({ connections: { jira: c }, fetch: router(["A-3"]), now: () => t });
    await jiraSearchKeys(ctx, c, ["A-3"]  .concat(["A-1"]), ["summary"]);
    t += 10 * 60_000 + 1;
    const before = ctx.requests.length;
    await jiraSearchKeys(ctx, c, ["A-3"], ["summary"]).catch(() => {});
    expect(ctx.requests.length).toBeGreaterThan(before);
  });

  test("chunks of 100 run in parallel and rejects only when all failed", async () => {
    const c = conn();
    const keys = Array.from({ length: 150 }, (_, i) => `A-${i + 1}`);
    const ctx = createTestSourceCtx({ connections: { jira: c }, fetch: router([]) });
    expect(await jiraSearchKeys(ctx, c, keys, ["summary"])).toHaveLength(150);
    expect(ctx.requests).toHaveLength(2);

    const c2 = conn();
    const failing = createTestSourceCtx({ connections: { jira: c2 }, fetch: () => reply({}, 500, "Server Error") });
    await expect(jiraSearchKeys(failing, c2, ["A-1"], ["summary"])).rejects.toMatchObject({ code: "source-upstream" });

    const c3 = conn();
    const half = createTestSourceCtx({
      connections: { jira: c3 },
      fetch: (url, init) => (jqlOf(init).includes("A-1,") ? reply({}, 500, "Server Error") : router([])(url, init)),
    });
    const got = await jiraSearchKeys(half, c3, keys, ["summary"]);
    expect(got).toHaveLength(50);
  });

  test("v2 answering 404 is remembered", async () => {
    const c = conn();
    const ctx = createTestSourceCtx({
      connections: { jira: c },
      fetch: (url, init) => (url.includes("/rest/api/3/") ? (keysOf(jqlOf(init)).includes("A-2") ? badRequest() : router([])(url, init)) : notFound()),
    });
    await jiraSearchKeys(ctx, c, ["A-1", "A-2"], ["summary"]);
    const v2 = ctx.requests.filter((r) => r.url.includes("/rest/api/2/")).length;
    await jiraSearchKeys(ctx, c, ["A-1", "A-5", "A-2"], ["summary"]).catch(() => {});
    expect(ctx.requests.filter((r) => r.url.includes("/rest/api/2/")).length).toBe(v2);
  });
});

describe("count", () => {
  test("v3 approximate count", async () => {
    const c = conn();
    const ctx = createTestSourceCtx({ connections: { jira: c }, fetch: () => reply({ count: 7 }) });
    expect(await source("jira-count").fetch!({ jql: "x", display: "number", notify: false }, ctx)).toEqual({ total: 7, slices: [] });
  });

  test("404 falls to v2 total, then to counting results", async () => {
    const c = conn();
    const v2 = createTestSourceCtx({
      connections: { jira: c },
      fetch: (url) => (url.includes("/rest/api/3/") ? notFound() : reply({ total: 42, issues: [] })),
    });
    expect((await source("jira-count").fetch!({ jql: "x", display: "number" }, v2)).total).toBe(42);
    expect(new URL(v2.requests[1]!.url).searchParams.get("maxResults")).toBe("0");

    const c2 = conn();
    const none = createTestSourceCtx({
      connections: { jira: c2 },
      fetch: (url) => (url.includes("approximate-count") || url.includes("maxResults=0") ? notFound() : reply({ issues: [issue("A-1"), issue("A-2")], isLast: true })),
    });
    expect((await source("jira-count").fetch!({ jql: "x", display: "number" }, none)).total).toBe(2);
  });

  test("breakdown slices, sampled when fewer issues than total", async () => {
    const c = conn();
    const ctx = createTestSourceCtx({
      connections: { jira: c },
      fetch: (url) =>
        url.includes("approximate-count")
          ? reply({ count: 5 })
          : reply({ issues: [issue("A-1", "Open"), issue("A-2", "Done", "done"), issue("A-3", "Open")], isLast: true }),
    });
    const data = await source("jira-count").fetch!({ jql: "x", display: "status" }, ctx);
    expect(data).toEqual({ total: 5, slices: [{ label: "Open", count: 2 }, { label: "Done", count: 1 }], sampled: 3 });
  });

  test("notifies the total only when notify is true", async () => {
    const c = conn();
    let total = 3;
    const mk = () => createTestSourceCtx({ connections: { jira: c }, key: `count:${n}:${Math.random()}`, fetch: () => reply({ count: total }) });
    const ctx = mk();
    const s = source("jira-count");
    await s.fetch!({ jql: "x", display: "number", notify: true }, ctx);
    total = 4;
    await s.fetch!({ jql: "x", display: "number", notify: true }, ctx);
    expect(ctx.toasts).toEqual([{ title: "Jira count", body: "Count: 4" }]);
    const off = mk();
    await s.fetch!({ jql: "x", display: "number", notify: false }, off);
    total = 5;
    await s.fetch!({ jql: "x", display: "number", notify: false }, off);
    expect(off.toasts).toEqual([]);
  });
});

describe("issues notifications", () => {
  test("line is KEY: summary (status), signature status and assignee", async () => {
    const c = conn();
    let status = "Open";
    const ctx = createTestSourceCtx({ connections: { jira: c }, fetch: () => reply({ issues: [issue("A-1", status)], isLast: true }) });
    const s = source("jira-issues");
    await s.fetch!({ jql: "x", max: 5, columns: [] }, ctx);
    status = "Done";
    await s.fetch!({ jql: "x", max: 5, columns: [] }, ctx);
    expect(ctx.toasts).toHaveLength(1);
    expect(ctx.toasts[0]).toMatchObject({ title: "Jira issues", body: "A-1: s A-1 (Done)" });
  });
});

describe("sprint", () => {
  const sprintRouter = (active: unknown[], issues: () => unknown[]) => (url: string) => {
    if (url.includes("/board/")) return reply({ values: active });
    if (url.includes("/rest/api/2/field")) return reply([]);
    return reply({ issues: issues(), total: issues().length });
  };

  test("boardId 0 is not configured", async () => {
    const ctx = createTestSourceCtx({ connections: { jira: conn() } });
    await expect(source("jira-sprint").fetch!({ boardId: 0, columns: [] }, ctx)).rejects.toMatchObject({ code: "source-not-configured", message: "No board is set." });
  });

  test("no active sprint gives null", async () => {
    const ctx = createTestSourceCtx({ connections: { jira: conn() }, fetch: sprintRouter([], () => []) });
    expect(await source("jira-sprint").fetch!({ boardId: 4, columns: [] }, ctx)).toBeNull();
  });

  test("categories, counts and column notifications", async () => {
    const c = conn();
    let doneStatus = "indeterminate";
    const now = Date.parse("2026-10-20T12:00:00Z");
    const ctx = createTestSourceCtx({
      connections: { jira: c },
      now: () => now,
      fetch: sprintRouter([{ id: 9, name: "S1", goal: "ship", endDate: "2026-10-23T12:00:00Z" }], () => [issue("A-1", "Open", "new"), issue("A-2", "Doing", doneStatus), issue("A-3", "Done", "done")]),
    });
    const s = source("jira-sprint");
    const data = await s.fetch!({ boardId: 4, columns: ["points"] }, ctx);
    expect(data).toMatchObject({ name: "S1", goal: "ship", daysLeft: 3, done: 1, total: 3 });
    expect(data.todo.map((i: { key: string }) => i.key)).toEqual(["A-1"]);
    expect(data.doing.map((i: { key: string }) => i.key)).toEqual(["A-2"]);
    doneStatus = "done";
    await s.fetch!({ boardId: 4, columns: ["points"] }, ctx);
    expect(ctx.toasts).toHaveLength(1);
    expect(ctx.toasts[0]).toMatchObject({ title: "Sprint S1", body: "A-2: s A-2 (Done)" });
  });
});

describe("option sources", () => {
  test("filters: favourites then presets; [] on failure", async () => {
    const c = conn();
    const ctx = createTestSourceCtx({ connections: { jira: c }, fetch: () => reply([{ id: "10", name: "Mine" }]) });
    const list = (await source("jira-filters").actions!["jira-filters"]!(undefined, {}, ctx)) as { value: string; label: string }[];
    expect(list[0]).toEqual({ value: "filter = 10", label: "Mine" });
    expect(list).toHaveLength(5);
    const bad = createTestSourceCtx({ connections: { jira: c }, fetch: () => reply({}, 500, "x") });
    expect(await source("jira-filters").actions!["jira-filters"]!(undefined, {}, bad)).toEqual([]);
  });

  test("boards", async () => {
    const ctx = createTestSourceCtx({ connections: { jira: conn() }, fetch: () => reply({ values: [{ id: 3, name: "Board" }, { name: "no id" }] }) });
    expect(await source("jira-boards").actions!["jira-boards"]!(undefined, {}, ctx)).toEqual([{ value: "3", label: "Board" }]);
  });
});

describe("jiraInfo", () => {
  const detail = issue("A-1", "Open", "new", { customfield_7: 3, description: { type: "doc" }, timespent: 3600 });
  const router = (url: string) => {
    if (url.includes("/rest/api/2/field")) return reply([{ id: "customfield_7", name: "Story Points" }]);
    return reply({ issues: [detail], isLast: true });
  };

  test("rejects a bad key and a missing issue", async () => {
    const c = conn();
    const ctx = createTestSourceCtx({ connections: { jira: c }, fetch: router });
    await expect(jiraInfo(ctx, "nope")).rejects.toMatchObject({ code: "dashboardInvalid", message: "Not an issue key." });
    const empty = createTestSourceCtx({ connections: { jira: conn() }, fetch: (url) => (url.includes("/field") ? reply([]) : reply({ issues: [], isLast: true })) });
    await expect(jiraInfo(empty, "A-9")).rejects.toMatchObject({ code: "dashboardNotFound", message: "The issue was not found." });
  });

  test("detail with points, description as received and url; reachable as the info action", async () => {
    const c = conn();
    const ctx = createTestSourceCtx({ connections: { jira: c }, fetch: router });
    const info = await jiraInfo(ctx, "A-1");
    expect(info).toMatchObject({ key: "A-1", points: 3, description: { type: "doc" }, timeSpent: 3600, url: `${c.baseUrl}/browse/A-1` });
    const viaAction = (await source("jira-issues").actions!.info!({ key: "A-1" }, {}, ctx)) as { key: string };
    expect(viaAction.key).toBe("A-1");
  });
});

describe("project keys", () => {
  test("cached 10 min per connection, [] on failure or without a connection", async () => {
    const c = conn();
    let t = 0;
    let fail = false;
    const ctx = createTestSourceCtx({ connections: { jira: c }, now: () => t, fetch: () => (fail ? reply({}, 500, "x") : reply([{ key: "ABC" }, { key: "XY" }])) });
    expect(await jiraProjectKeys(ctx)).toEqual(["ABC", "XY"]);
    await jiraProjectKeys(ctx);
    expect(ctx.requests).toHaveLength(1);
    t = 10 * 60_000 + 1;
    fail = true;
    expect(await jiraProjectKeys(ctx)).toEqual([]);
    expect(await jiraProjectKeys(createTestSourceCtx())).toEqual([]);
  });
});

describe("fieldIds", () => {
  test("a failed lookup gives no ids and is not cached", async () => {
    const c = conn();
    let ok = false;
    const ctx = createTestSourceCtx({
      connections: { jira: c },
      fetch: (url) => (url.includes("/field") ? (ok ? reply([{ id: "cf_1", name: "Sprint" }]) : reply({}, 500, "x")) : reply({ issues: [issue("A-1", "Open", "new", { cf_1: [{ name: "S9", state: "active" }] })], isLast: true })),
    });
    const s = source("jira-issues");
    const first = await s.fetch!({ jql: "x", max: 1, columns: ["sprint"] }, ctx);
    expect(first.issues[0].sprint).toBe("");
    ok = true;
    const second = await s.fetch!({ jql: "x", max: 1, columns: ["sprint"] }, ctx);
    expect(second.issues[0].sprint).toBe("S9");
  });
});

test("kinds", () => {
  expect(jiraKinds().map((k) => [k.id, k.source, k.category])).toEqual([
    ["jira-issues", "jira-issues", "jira"],
    ["jira-count", "jira-count", "jira"],
    ["jira-sprint", "jira-sprint", "jira"],
  ]);
});
