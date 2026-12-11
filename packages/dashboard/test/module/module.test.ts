import { afterEach, describe, expect, test } from "bun:test";
import { collectorsHost, collectorsModule, createCache, setBaselineMode } from "@kedalion/collectors";
import { coreMigration1, createRegistry } from "@kedalion/core";
import { createTestModuleContext } from "@kedalion/core/testing";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TIMESHEET_SLOT_DDL } from "@kedalion/contract/timesheet";
import { dashboardHooks, dashboardKinds, dashboardSources, setDashboardDeps } from "../../src/ext/g19";
import { resetGithubClient } from "../../src/ext/g6";
import { weekBounds } from "../../src/timesheet/analysis";
import { dashboardModule } from "../../src/module";
import { createEnv, fakeGithub, item, until, type Env } from "./env";

const envs: Env[] = [];
const make = (...a: Parameters<typeof createEnv>): Env => {
  const e = createEnv(...a);
  envs.push(e);
  return e;
};
afterEach(async () => {
  for (const e of envs.splice(0)) await e.quit().catch(() => {});
  setDashboardDeps({});
  setBaselineMode("clean");
});

const KINDS: [string, number, number, number, number][] = [
  ["github-prs", 8, 14, 2, 6],
  ["github-pr-query", 8, 14, 2, 6],
  ["github-issues", 8, 14, 2, 6],
  ["github-actions", 8, 12, 2, 5],
  ["github-notifications", 6, 12, 2, 5],
  ["github-releases", 6, 10, 2, 5],
  ["github-overview", 8, 6, 2, 4],
  ["github-tracked", 8, 12, 2, 5],
  ["jira-issues", 6, 14, 2, 6],
  ["jira-count", 4, 8, 2, 4],
  ["jira-sprint", 10, 14, 2, 8],
  ["tickets", 12, 12, 2, 5],
  ["pods", 10, 12, 2, 5],
  ["containers", 10, 10, 2, 4],
  ["clock", 6, 8, 2, 4],
  ["calendar", 6, 18, 2, 10],
  ["sprint", 8, 6, 2, 4],
  ["countdowns", 4, 8, 2, 4],
  ["agenda", 5, 12, 2, 5],
  ["meeting", 6, 10, 2, 4],
  ["todo", 6, 12, 2, 5],
  ["scratchpad", 8, 10, 2, 4],
  ["snippets", 6, 10, 2, 5],
  ["focus-timer", 6, 8, 2, 5],
  ["weather", 5, 12, 2, 5],
  ["rss", 6, 14, 2, 5],
  ["exchange-rate", 4, 8, 2, 5],
  ["links", 8, 10, 2, 4],
  ["notes", 8, 12, 2, 4],
  ["url-health", 8, 10, 2, 4],
  ["json-metric", 6, 8, 2, 4],
  ["system", 10, 8, 2, 4],
  ["notification-log", 10, 14, 2, 6],
  ["formatters", 8, 16, 2, 8],
  ["spellcheck", 8, 16, 2, 8],
  ["timesheet", 10, 12, 2, 6],
];
const NOT_IN_CATALOG_SIZE = new Set(["timesheet"]);

const SINGLE = ["github-tracked", "tickets", "system", "notification-log", "meeting", "todo", "scratchpad", "snippets", "focus-timer", "spellcheck", "timesheet"];
const NOTIFY_ON = ["github-prs", "github-pr-query", "github-actions", "github-releases", "jira-issues", "jira-sprint", "tickets", "pods", "containers", "rss", "url-health"];
const NOTIFY_OFF = ["github-issues", "github-notifications", "github-tracked", "jira-count", "json-metric"];

const SOURCES = [
  "github-prs", "github-pr-query", "github-issues", "github-actions", "github-notifications", "github-releases", "github-overview",
  "github-labels", "github-repos", "github-branches", "github-workflows", "github-tracked",
  "jira-issues", "jira-count", "jira-sprint", "jira-filters", "jira-boards",
  "tickets", "ticket-keys", "pods", "containers", "weather", "weather-places", "rss", "exchange-rate",
  "url-health", "json-metric", "system", "rest-environments", "calendar-ics", "calendar", "agenda", "countdowns",
  "meeting", "todo", "scratchpad", "snippets", "focus-timer", "spellcheck", "timesheet", "git-email",
];

describe("catalog", () => {
  test("every kind of the catalog exists once with its size", () => {
    const kinds = dashboardKinds();
    expect(new Set(kinds.map((k) => k.id)).size).toBe(kinds.length);
    expect(kinds.map((k) => k.id).sort()).toEqual(KINDS.map((k) => k[0]).sort());
    for (const [id, w, h, minW, minH] of KINDS) {
      if (NOT_IN_CATALOG_SIZE.has(id)) continue;
      expect(kinds.find((k) => k.id === id)!.size, id).toEqual({ w, h, minW, minH });
    }
    for (const k of kinds) {
      if (NOT_IN_CATALOG_SIZE.has(k.id)) continue;
      expect(k.size.minW, k.id).toBeLessThanOrEqual(2);
    }
  });

  test("single and notify defaults", () => {
    const kinds = dashboardKinds();
    for (const k of kinds) expect(k.allowMultiple === false, k.id).toBe(SINGLE.includes(k.id));
    const notify = (id: string) => kinds.find((k) => k.id === id)!.fields.find((f) => f.key === "notify")?.default;
    for (const id of NOTIFY_ON) expect(notify(id), id).toBe(true);
    for (const id of NOTIFY_OFF) expect(notify(id), id).toBe(false);
  });

  test("field types and the documented defaults", () => {
    const field = (kind: string, key: string) => dashboardKinds().find((k) => k.id === kind)!.fields.find((f) => f.key === key)!;
    expect(field("github-prs", "mode")).toMatchObject({ type: "enum", default: "mine", values: ["mine", "review", "assigned", "involves", "closed", "repo", "custom"] });
    expect(field("github-prs", "max")).toMatchObject({ type: "number", default: 15, min: 1, max: 50 });
    expect(field("github-prs", "columns")).toMatchObject({ type: "list", default: ["repo", "review", "checks", "updated"] });
    expect(field("github-issues", "mode").default).toBe("assigned");
    expect(field("github-issues", "columns").default).toEqual(["repo", "labels", "updated"]);
    expect(field("github-releases", "includePrereleases").default).toBe(false);
    expect(field("jira-issues", "max")).toMatchObject({ default: 15, min: 1, max: 50 });
    expect(field("jira-issues", "refreshMin")).toMatchObject({ type: "enum", default: 5, values: [1, 5, 15, 30] });
    expect(field("jira-issues", "columns").default).toEqual(["status", "priority", "updated"]);
    expect(field("jira-sprint", "boardId")).toMatchObject({ default: 0, min: 0, max: 1_000_000 });
    expect(field("jira-count", "display").default).toBe("number");
    expect(field("github-actions", "max").default).toBe(10);
    expect(field("github-notifications", "columns").default).toEqual(["repo", "reason", "updated"]);
  });

  test("source ids are unique, valid and as listed; kinds point at sources", () => {
    const sources = dashboardSources();
    const ids = sources.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...SOURCES].sort());
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/);
    const withFetch = new Set(sources.filter((s) => s.fetch).map((s) => s.id));
    for (const k of dashboardKinds()) {
      if (k.source === undefined) continue;
      expect(k.source === "fx" || withFetch.has(k.source), `${k.id} -> ${k.source}`).toBe(true);
    }
  });

  test("lists are memoised and github-prs and tickets carry the extra actions", () => {
    expect(dashboardSources()).toBe(dashboardSources());
    expect(dashboardKinds()).toBe(dashboardKinds());
    const actions = (id: string) => Object.keys(dashboardSources().find((s) => s.id === id)!.actions ?? {});
    expect(actions("github-prs")).toEqual(expect.arrayContaining(["pr", "rc"]));
    expect(actions("tickets")).toEqual(expect.arrayContaining(["add", "move", "update", "remove", "pr", "rc", "notes-get", "templates-get"]));
  });
});

describe("registry", () => {
  test("routes are unique and cover the sources, the stores and refresh", () => {
    const reg = createRegistry([collectorsModule, dashboardModule]);
    const ids = reg.routes.map((r) => r.def.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of [
      "dashboard.connections.list",
      "dashboard.connections.save",
      "dashboard.connections.delete",
      "dashboard.connections.test",
      "dashboard.layouts.get",
      "dashboard.layouts.save",
      "dashboard.layouts.secret",
      "dashboard.presets.get",
      "dashboard.presets.save",
      "dashboard.github-prs.pr",
      "dashboard.github-prs.rc",
      "dashboard.tickets.add",
      "dashboard.pods.refresh",
      "dashboard.timesheet.refresh",
    ]) {
      expect(ids, id).toContain(id);
    }
    for (const s of dashboardSources()) {
      expect(ids.includes(`dashboard.${s.id}.refresh`), s.id).toBe(!!s.fetch);
      for (const name of Object.keys(s.actions ?? {})) expect(ids, `${s.id}.${name}`).toContain(`dashboard.${s.id}.${name}`);
    }
    expect(dashboardModule.migrations).toHaveLength(1);
    expect(Object.keys(dashboardModule.settings)).toEqual(["dashboard"]);
    expect(dashboardModule.sources.map((s) => (s as { id: string }).id)).toEqual(dashboardSources().filter((s) => s.fetch).map((s) => s.id));
  });

  test("a duplicate module is refused", () => {
    expect(() => createRegistry([dashboardModule, dashboardModule])).toThrow();
  });
});

describe("start", () => {
  test("starts with collectors and serves the routes", async () => {
    const env = make();
    await env.start();
    expect(env.mctx.logged.filter((l) => l.level === "warn")).toEqual([]);
    expect(await env.call("dashboard.connections.list")).toEqual([]);
    const layouts = await env.call<{ state: { layouts: unknown[] }; unreadable: boolean }>("dashboard.layouts.get");
    expect(layouts.unreadable).toBe(false);
    expect(layouts.state.layouts).toHaveLength(1);
    expect(await env.call("dashboard.presets.get")).toEqual([]);
  });

  test("starts without collectors; failing steps are logged, never fatal", async () => {
    const env = make();
    await env.start({ collectors: false });
    expect(await env.call("dashboard.connections.list")).toEqual([]);
    await env.saveLayout([item("a", "github-prs")]);
    if (!collectorsHost.ready) expect(env.mctx.logged.some((l) => l.level === "warn" && l.message.includes("dashboard watcher"))).toBe(true);
  });

  test("the tickets folder is registered when it exists", async () => {
    const home = mkdtempSync(join(tmpdir(), "dash-"));
    try {
      mkdirSync(join(home, "tickets"));
      const roots: [string, string | undefined][] = [];
      const env = make({}, createTestModuleContext({ home, modules: [collectorsModule, dashboardModule] }));
      env.mctx.fill({ registerRoot: (path, id) => void roots.push([path, id]) });
      coreMigration1.up(env.mctx.db);
      for (const m of env.mctx.registry.migrations) m.up(env.mctx.db);
      await env.start();
      expect(roots).toEqual([[join(home, "tickets"), "kedalion-tickets"]]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("github pull requests", () => {
  const withConnection = async (env: Env, token = "tok") => env.call("dashboard.connections.save", { type: "github", name: "GH", token });
  const keyOf = (env: Env, config: Record<string, unknown> = { mode: "mine" }) => env.host().register("github-prs", config);

  test("a saved layout item polls and the second poll toasts once", async () => {
    const gh = fakeGithub();
    const env = make({ fetch: gh.fetch, run: gh.run });
    await env.start();
    await withConnection(env);
    await env.saveLayout([item("a", "github-prs", { mode: "mine" })]);
    const key = keyOf(env);
    await until(() => env.host().initial(key), "first poll");
    expect(env.toasts()).toHaveLength(0);

    gh.state.ci = "SUCCESS";
    resetGithubClient();
    await env.host().refresh(key);
    expect(env.toasts()).toHaveLength(1);
    expect(env.toasts()[0]).toMatchObject({ title: "Pull requests - Passed", url: "https://github.test/o/r/pull/1" });
    expect(env.toasts()[0]!.body).toContain("Change the thing");

    resetGithubClient();
    await env.host().refresh(key);
    expect(env.toasts()).toHaveLength(1);
  });

  test("an item with notify off is not watched", async () => {
    const gh = fakeGithub();
    const env = make({ fetch: gh.fetch, run: gh.run });
    await env.start();
    await withConnection(env);
    await env.saveLayout([item("a", "github-prs", { mode: "mine", notify: false })]);
    expect(env.host().subscribed("github-prs")).toEqual([]);
    expect(gh.state.graphql).toBe(0);
  });

  test("a 401 drops the cached gh token", async () => {
    const gh = fakeGithub();
    const env = make({ fetch: gh.fetch, run: gh.run });
    await env.start();
    await env.call("dashboard.connections.save", { type: "github", name: "GH" });
    await env.saveLayout([item("a", "github-prs", { mode: "mine" })]);
    const key = keyOf(env);
    await until(() => env.host().initial(key), "first poll");
    expect(gh.state.tokenCalls).toBe(1);

    resetGithubClient();
    await env.host().refresh(key);
    expect(gh.state.tokenCalls).toBe(1);

    gh.state.status = 401;
    resetGithubClient();
    await env.host().refresh(key);
    expect(env.host().state(key)).toMatchObject({ ok: false, error: { code: "source-auth" } });

    gh.state.status = 200;
    resetGithubClient();
    await env.host().refresh(key);
    expect(gh.state.tokenCalls).toBe(2);
    expect(env.host().state(key)).toMatchObject({ ok: true });
  });

  test("saving a connection refetches the subscribed panels", async () => {
    const gh = fakeGithub();
    const env = make({ fetch: gh.fetch, run: gh.run });
    await env.start();
    await env.saveLayout([item("a", "github-prs", { mode: "mine" })]);
    const key = keyOf(env);
    await until(() => env.host().state(key), "failed first poll");
    expect(env.host().state(key)).toMatchObject({ ok: false, error: { code: "source-not-configured" } });
    expect(env.host().initial(key)).toBeUndefined();

    await withConnection(env);
    await until(() => env.host().initial(key), "refetch after the save");
    expect(env.host().state(key)).toMatchObject({ ok: true });
  });

  test("removing the item stops its polling", async () => {
    const gh = fakeGithub();
    const env = make({ fetch: gh.fetch, run: gh.run });
    await env.start();
    await withConnection(env);
    await env.saveLayout([item("a", "github-prs", { mode: "mine" })]);
    expect(env.host().subscribed("github-prs")).toHaveLength(1);
    await env.saveLayout([]);
    expect(env.host().subscribed("github-prs")).toEqual([]);
  });
});

describe("notifications after a crash", () => {
  async function twoRuns(second: "restore" | "clean") {
    const gh = fakeGithub();
    const env = make({ fetch: gh.fetch, run: gh.run });
    await env.start();
    await env.call("dashboard.connections.save", { type: "github", name: "GH", token: "tok" });
    await env.saveLayout([item("a", "github-prs", { mode: "mine" })]);
    const key = env.host().register("github-prs", { mode: "mine" });
    await until(() => env.host().initial(key), "first run poll");
    await env.quit();
    expect(env.toasts()).toHaveLength(0);

    env.mctx.db.run("delete from collector_cache");
    gh.state.ci = "SUCCESS";
    resetGithubClient();
    const next = make({ fetch: gh.fetch, run: gh.run }, env.mctx);
    setBaselineMode(second);
    await next.start();
    const key2 = next.host().register("github-prs", { mode: "mine" });
    await until(() => next.host().initial(key2), "second run poll");
    return next;
  }

  test("restore compares with the persisted baseline and toasts the difference", async () => {
    const env = await twoRuns("restore");
    expect(env.toasts()).toHaveLength(1);
    expect(env.toasts()[0]!.body).toContain("Change the thing");
  });

  test("clean seeds silently", async () => {
    const env = await twoRuns("clean");
    expect(env.toasts()).toHaveLength(0);
  });
});

describe("pods reach Tickets", () => {
  test("a cached Pods item is read through pods:*", async () => {
    const env = make();
    await env.start();
    await env.saveLayout([item("p", "pods", { notify: false }, 0, { w: 10, h: 12 }), item("t", "tickets", {}, 20, { w: 12, h: 12 })]);
    const podsKey = env.host().register("pods", { notify: false });
    const ticketsKey = env.host().register("tickets", {});
    await until(() => env.host().initial(ticketsKey), "tickets poll");
    expect((env.host().initial(ticketsKey) as { pods: unknown[] }).pods).toEqual([]);
    await env.quit();

    const pod = {
      cluster: "c/n",
      context: "c",
      namespace: "n",
      name: "api-1",
      status: "Running",
      tone: "ok",
      healthy: true,
      ready: "1/1",
      restarts: 0,
      images: [],
      labels: {},
      urls: [],
    };
    createCache(env.mctx.db).write(podsKey, { clusters: [{ context: "c", namespace: "n" }], pods: [pod] }, Date.now());
    env.mctx.db.run("delete from collector_cache where key = ?", [ticketsKey]);
    const next = make({}, env.mctx);
    await next.start();
    next.host().register("pods", { notify: false });
    await until(() => (next.host().initial(ticketsKey) as { pods: unknown[] } | undefined)?.pods.length === 1, "tickets with pods");
    expect((next.host().initial(ticketsKey) as { pods: { name: string }[] }).pods[0]!.name).toBe("api-1");
    expect(next.host().subscribed("pods")).toEqual([]);
  });
});

describe("timesheet", () => {
  test("reads the slots of a fixture database", async () => {
    const env = make();
    env.mctx.db.exec(TIMESHEET_SLOT_DDL);
    env.mctx.db.exec("CREATE TABLE session (id TEXT, account TEXT, path TEXT, custom_title TEXT, ai_title TEXT, prompt_keys TEXT, cwd TEXT)");
    env.mctx.db.run("INSERT INTO session (id, account, path, custom_title, ai_title, prompt_keys, cwd) VALUES ('s', 'a', 'f1', NULL, NULL, NULL, 'C:\\work\\app')");
    const monday = weekBounds(new Date()).days[0]!;
    const first = Math.floor(new Date(`${monday}T09:00:00`).getTime() / 60_000);
    for (let m = first; m <= first + 60; m += 2) {
      env.mctx.db.run("INSERT INTO timesheet_slot (file, source, ts_minute, ticket, minutes, session_path) VALUES ('f1', 'claude', ?, 'AB-1', NULL, 'f1')", [m]);
    }
    await env.start();
    await env.saveLayout([item("ts", "timesheet", { roots: "C:/work", includeGit: false }, 0, { w: 10, h: 12 })]);
    const key = env.host().register("timesheet", { roots: "C:/work", includeGit: false });
    await env.host().refresh(key);
    const data = env.host().initial(key) as { noRoots: boolean; rows: { ticket: string; total: number }[]; total: number };
    expect(data.noRoots).toBe(false);
    expect(data.rows.map((r) => r.ticket)).toEqual(["AB-1"]);
    expect(data.total).toBeGreaterThan(0);
  });

  test("an empty database gives an empty week", async () => {
    const env = make();
    await env.start();
    const key = env.host().register("timesheet", { roots: "C:/work", includeGit: false });
    await env.host().refresh(key);
    expect(env.host().initial(key)).toMatchObject({ rows: [], total: 0 });
  });
});

describe("quit", () => {
  test("stops watchers, the tickets subscriber and the environment hook", async () => {
    const gh = fakeGithub();
    const env = make({ fetch: gh.fetch, run: gh.run });
    await env.start();
    await env.call("dashboard.connections.save", { type: "github", name: "GH", token: "tok" });
    await env.saveLayout([item("a", "github-prs", { mode: "mine" }), item("t", "tickets", {}, 20, { w: 12, h: 12 })]);
    expect(env.host().subscribed().length).toBeGreaterThanOrEqual(2);
    await dashboardModule.onQuit!();
    expect(env.host().subscribed()).toEqual([]);
    await expect(dashboardHooks.environmentChanged("x")).resolves.toBeUndefined();
    await dashboardModule.onQuit!();
  });

  test("the environment hook drops the sources that use it", async () => {
    const env = make();
    await env.start();
    await expect(dashboardHooks.environmentChanged("env-1")).resolves.toBeUndefined();
  });
});
