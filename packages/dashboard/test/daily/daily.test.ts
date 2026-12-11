import { describe, expect, test } from "bun:test";
import { dailyKinds, dailySources } from "../../src/ext/g17";
import { dashboardMigrations } from "../../src/base/migration";
import { filterIsToday } from "../../src/daily/model";
import { focusTimerSource, scratchpadSource, snippetsSource, todoSource } from "../../src/daily/sources";
import { createTestSourceCtx, testConnection, type TestSourceOptions } from "../../src/testing";

const setup = (o: TestSourceOptions = {}) => createTestSourceCtx({ ...o, migrate: (db) => dashboardMigrations()[0]!.up(db) });
const todo = (name: string, ctx: ReturnType<typeof setup>, payload?: unknown, filter = "") =>
  todoSource.actions![name]!(payload, { filter }, ctx) as Promise<{ items: any[]; remote: boolean }>;

describe("registry", () => {
  test("sources and kinds", () => {
    expect(dailySources().map((s) => s.id)).toEqual(["meeting", "todo", "scratchpad", "snippets", "focus-timer", "spellcheck"]);
    const kinds = Object.fromEntries(dailyKinds().map((k) => [k.id, k]));
    expect(Object.keys(kinds)).toEqual(["meeting", "todo", "scratchpad", "snippets", "focus-timer", "spellcheck"]);
    expect(kinds["todo"]!.size).toEqual({ w: 6, h: 12, minW: 2, minH: 5 });
    expect(kinds["focus-timer"]!.pauseOffscreen).toBe(false);
    expect(dailyKinds().every((k) => k.allowMultiple === false)).toBe(true);
    expect(filterIsToday("Today | overdue")).toBe(true);
    expect(filterIsToday("todayish")).toBe(false);
  });
});

describe("todo local", () => {
  test("add, toggle, edit, remove, clear-done", async () => {
    const ctx = setup();
    await todo("add", ctx, { text: "  one " });
    const r = await todo("add", ctx, { text: "two" });
    expect(r).toEqual({ items: [expect.objectContaining({ text: "one", done: false }), expect.objectContaining({ text: "two" })], remote: false });
    await todo("add", ctx, { text: "   " });
    const [a, b] = r.items;
    expect((await todo("toggle", ctx, { id: a.id })).items[0].done).toBe(true);
    expect((await todo("toggle", ctx, { id: "zz" })).items[0].done).toBe(true);
    expect((await todo("edit", ctx, { id: b.id, text: "deux" })).items[1].text).toBe("deux");
    expect((await todo("edit", ctx, { id: b.id, text: " " })).items[1].text).toBe("deux");
    expect((await todo("clear-done", ctx)).items.map((t) => t.id)).toEqual([b.id]);
    expect((await todo("remove", ctx, { id: b.id })).items).toEqual([]);
    expect(((await todoSource.fetch!({ filter: "" }, ctx)) as { remote: boolean }).remote).toBe(false);
  });

  test("max 200", async () => {
    const ctx = setup();
    for (let i = 0; i < 201; i++) await todo("add", ctx, { text: `t${i}` });
    expect((await todoSource.fetch!({ filter: "" }, ctx)).items).toHaveLength(200);
  });
});

describe("todo Todoist", () => {
  const conn = testConnection("todoist", { baseUrl: "https://todo.test/api" });
  const make = (calls: { method: string; url: string; body?: string }[], tasks: unknown[] = [], quick: unknown = { id: "q1" }) =>
    setup({
      connections: { todoist: conn },
      fetch: (url, init) => {
        calls.push({ method: init?.method ?? "GET", url, body: init?.body as string | undefined });
        if (url.includes("/projects")) return Response.json({ results: [{ id: "p1", name: "Home" }] });
        if (url.includes("/tasks/quick")) return Response.json(quick);
        if (url.includes("/tasks") && (init?.method ?? "GET") === "GET") return Response.json({ results: tasks });
        return new Response(null, { status: 204 });
      },
    });

  test("fetch maps tasks with and without a filter", async () => {
    const calls: { method: string; url: string }[] = [];
    const ctx = make(calls, [
      { id: "1", content: "buy", priority: 4, project_id: "p1", labels: ["a", 3], due: { date: "2026-01-02" } },
      { id: 2, content: "bad" },
    ]);
    const data = await todoSource.fetch!({ filter: "" }, ctx);
    expect(data).toEqual({ items: [{ id: "1", text: "buy", done: false, due: "2026-01-02", priority: 4, project: "Home", labels: ["a"] }], remote: true });
    expect(calls.map((c) => c.url).sort()).toEqual(["https://todo.test/api/projects?limit=200", "https://todo.test/api/tasks?limit=200"]);
    calls.length = 0;
    await todoSource.fetch!({ filter: "today | overdue" }, ctx);
    expect(calls.map((c) => c.url)).toContain("https://todo.test/api/tasks/filter?limit=200&query=today+%7C+overdue");
    expect(ctx.requests[0]!.init!.headers).toEqual(conn.headers);
  });

  test("a failed project lookup is ignored", async () => {
    const ctx = setup({
      connections: { todoist: conn },
      fetch: (url) => (url.includes("/projects") ? new Response("no", { status: 500 }) : Response.json({ results: [{ id: "1", content: "x" }] })),
    });
    expect((await todoSource.fetch!({ filter: "" }, ctx)).items).toEqual([{ id: "1", text: "x", done: false }]);
  });

  test("add uses quick add and sets today when the filter selects it", async () => {
    const calls: { method: string; url: string; body?: string }[] = [];
    const ctx = make(calls);
    await todo("add", ctx, { text: " buy milk p1 " }, "today");
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts.map((c) => c.url)).toEqual(["https://todo.test/api/tasks/quick", "https://todo.test/api/tasks/q1"]);
    expect(JSON.parse(posts[0]!.body!)).toEqual({ text: "buy milk p1" });
    expect(JSON.parse(posts[1]!.body!)).toEqual({ due_string: "today" });
    calls.length = 0;
    await todo("add", make(calls, [], { id: "q2", due: { date: "x" } }), { text: "a" }, "today");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    calls.length = 0;
    await todo("add", make(calls), { text: "a" }, "overdue");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    calls.length = 0;
    await todo("add", make(calls), { text: " " });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  test("toggle, edit, remove, clear-done", async () => {
    const calls: { method: string; url: string; body?: string }[] = [];
    const ctx = make(calls);
    const writes = () => calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.url.replace("https://todo.test/api", "")}`);
    await todo("toggle", ctx, { id: "a/b" });
    await todo("toggle", ctx, { id: "a", done: true });
    await todo("edit", ctx, { id: "a", text: " new " });
    await todo("remove", ctx, { id: "a" });
    await todo("clear-done", ctx);
    expect(writes()).toEqual(["POST /tasks/a%2Fb/close", "POST /tasks/a/reopen", "POST /tasks/a", "DELETE /tasks/a"]);
    expect(JSON.parse(calls.find((c) => c.body)!.body!)).toEqual({ content: "new" });
  });

  test("local rows stay stored while connected", async () => {
    const local = setup();
    await todo("add", local, { text: "kept" });
    const remoteCtx = { ...local, hasConnection: () => true, connection: async () => conn, fetch: (async () => Response.json({ results: [] })) as unknown as typeof fetch };
    expect((await todoSource.fetch!({ filter: "" }, remoteCtx)).remote).toBe(true);
    expect((await todoSource.fetch!({ filter: "" }, local)).items).toHaveLength(1);
  });
});

describe("scratchpad, snippets, focus timer", () => {
  test("scratchpad saves and caps", async () => {
    const ctx = setup();
    expect(await scratchpadSource.fetch!({}, ctx)).toEqual({ text: "" });
    expect(await scratchpadSource.actions!.save!({ text: "x".repeat(30000) }, {}, ctx)).toEqual({ text: "x".repeat(20000) });
    expect(await scratchpadSource.actions!.save!({ text: "hi" }, {}, ctx)).toEqual({ text: "hi" });
    expect(await scratchpadSource.actions!.save!({}, {}, ctx)).toEqual({ text: "" });
  });

  test("snippets add, edit, remove, limits", async () => {
    const ctx = setup();
    const act = (n: string, p: unknown) => snippetsSource.actions![n]!(p, {}, ctx) as { items: { id: string; label: string; text: string }[] };
    expect(act("add", { label: "", text: "T" }).items).toHaveLength(0);
    expect(act("add", { label: "L", text: "  " }).items).toHaveLength(0);
    const items = act("add", { label: " Sig ", text: "Best" }).items;
    expect(items).toEqual([{ id: expect.any(String), label: "Sig", text: "Best" }]);
    expect(act("edit", { id: items[0]!.id, label: "S2", text: "Bye" }).items[0]).toMatchObject({ label: "S2", text: "Bye" });
    expect(act("edit", { id: items[0]!.id, label: "", text: "Bye" }).items[0]!.label).toBe("S2");
    for (let i = 0; i < 60; i++) act("add", { label: `l${i}`, text: "t" });
    expect(act("add", { label: "z", text: "z" }).items).toHaveLength(50);
    expect(act("remove", { id: items[0]!.id }).items).toHaveLength(49);
    expect(act("remove", { id: "nope" }).items).toHaveLength(49);
    expect(await snippetsSource.fetch!({}, ctx)).toEqual({ items: expect.any(Array) });
  });

  test("focus timer done notifies", () => {
    const ctx = setup();
    focusTimerSource.actions!.done!({}, {}, ctx);
    expect(ctx.toasts).toEqual([{ title: "Focus timer", body: "Time is up." }]);
  });
});
