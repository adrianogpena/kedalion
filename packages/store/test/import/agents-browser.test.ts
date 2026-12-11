import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "@kedalion/core/ports";
import { agentsBrowserSources } from "../../src/import/agents-browser";
import type { ImportContext, ImportSource } from "../../src/import/types";
import { fakeHelpers, fakeVault, importDb, tempHome, type TempHome } from "./helpers";

const DDL = [
  `create table session_user (session_id text primary key, archived integer null, seen integer null, pinned text null, name text null,
    title text null, first_prompt text null, project text null, cwd text null, snapshot_at integer null, done_at integer null, error_at integer null)`,
  `create table folder (id text primary key, name text not null, position integer not null default 0)`,
  `create table folder_item (kind text not null, key text not null, folder_id text null, parent text null, position integer not null default 0, primary key (kind, key))`,
  `create table trash (id text primary key, account text not null, title text null, original_path text not null, trashed_at integer not null)`,
  `create table agents_project (path text primary key, position integer not null default 0, hidden integer not null default 0)`,
  `create table budget (id text primary key, account text not null default '', project text null, amount real not null, currency text not null,
    period text not null, reset_day integer null, warn_at real null, crit_at real null)`,
  `create unique index budget_scope on budget (account, coalesce(project, ''), period)`,
  `create table browser_favorite (position integer primary key, url text not null)`,
  `create table browser_target (origin text not null, name text not null, text text, selector text, label text, primary key (origin, name))`,
];

let t: TempHome;
let db: Db;
let drops: { path: string; message: string }[];
let idCounter: number;

beforeEach(() => {
  t = tempHome();
  db = importDb(t.home);
  for (const sql of DDL) db.exec(sql);
  drops = [];
  idCounter = 0;
});
afterEach(() => {
  db.close();
  t.cleanup();
});

function ctx(): ImportContext {
  return {
    db,
    home: t.home,
    from: t.home,
    vault: fakeVault(),
    helpers: fakeHelpers(),
    now: () => 1000,
    secret: () => undefined,
    seed: {},
    config: {},
    ids: { set() {}, get: () => undefined },
    drop: (path, message) => drops.push({ path, message }),
    newId: () => `${(++idCounter).toString(16).padStart(12, "0")}`,
  };
}

function sourceOf(id: string): ImportSource {
  const s = agentsBrowserSources().find((x) => x.id === id);
  if (!s) throw new Error(`no source ${id}`);
  return s;
}

async function run(id: string, json: unknown) {
  const writer = await sourceOf(id).prepare(json, ctx());
  return db.transaction(writer);
}

const rows = (sql: string) => db.all<Record<string, unknown>>(sql);
const ui = (key: string) => {
  const r = db.get<{ value: string }>("select value from ui_state where key = ?", [key]);
  return r ? JSON.parse(r.value) : undefined;
};

describe("agents-browser sources", () => {
  test("lists every file of the brief and none of g13's or the dropped ones", () => {
    const ids = agentsBrowserSources().map((s) => s.id);
    expect(ids).toEqual([
      "agents/projects.json",
      "agents/tree.json",
      "agents/seen.json",
      "agents/session-state.json",
      "agents/ui-state.json",
      "agents/trash/manifest.json",
      "agents/budgets.json",
      "agents/statusline.json",
      "browser/favorites.json",
      "browser/targets.json",
    ]);
  });

  test("projects: positions, hidden keys and a repeated run", async () => {
    const json = { projects: [{ id: "a", name: "A", path: "C:\\Work\\One" }, { id: "b", name: "B", path: "c:/work/two/" }], hidden: ["c:/work/two"] };
    expect((await run("agents/projects.json", json)).written).toBe(2);
    expect(rows("select * from agents_project order by position")).toEqual([
      { path: "c:/work/one", position: 0, hidden: 0 },
      { path: "c:/work/two", position: 1, hidden: 1 },
    ]);
    expect((await run("agents/projects.json", json)).written).toBe(0);
  });

  test("tree: folders, top order, session order and the ui_state key", async () => {
    const json = {
      folders: [{ id: "f1", name: "  Group  ", projects: ["p1", "p2"] }],
      topOrder: ["p3", "p1"],
      sessionOrder: { p3: ["s1", "s2"] },
      collapsed: ["folder:f1"],
      sort: "recent",
      view: "bogus",
    };
    await run("agents/tree.json", json);
    expect(rows("select * from folder")).toEqual([{ id: "f1", name: "Group", position: 0 }]);
    expect(rows("select kind, key, folder_id, parent, position from folder_item order by kind, folder_id, position")).toEqual([
      { kind: "project", key: "p3", folder_id: null, parent: null, position: 0 },
      { kind: "project", key: "p1", folder_id: "f1", parent: null, position: 0 },
      { kind: "project", key: "p2", folder_id: "f1", parent: null, position: 1 },
      { kind: "session", key: "s1", folder_id: null, parent: "p3", position: 0 },
      { kind: "session", key: "s2", folder_id: null, parent: "p3", position: 1 },
    ]);
    expect(ui("kedalion.agents.tree")).toEqual({ collapsed: ["folder:f1"], sort: "recent", view: "normal" });
    expect((await run("agents/tree.json", json)).written).toBe(0);
  });

  test("seen is stored without done_at; session-state keeps absent keys NULL", async () => {
    await run("agents/seen.json", { s1: 5000, "../bad": 1, s2: "x" });
    await run("agents/session-state.json", {
      s1: { pinned: true, archived: false, tags: ["x"] },
      s2: { pin: "bottom", name: " Named ", archived: true },
      s3: {},
    });
    expect(rows("select session_id, seen, done_at, pinned, name, archived from session_user order by session_id")).toEqual([
      { session_id: "s1", seen: 5000, done_at: null, pinned: "top", name: null, archived: 0 },
      { session_id: "s2", seen: null, done_at: null, pinned: "bottom", name: "Named", archived: 1 },
    ]);
    expect((await run("agents/session-state.json", { s2: { pin: "bottom", name: "Named", archived: true } })).written).toBe(0);
  });

  test("ui-state keeps activeProject, sections and the sidebar width only", async () => {
    await run("agents/ui-state.json", {
      version: 1,
      values: {
        "kedalion.agents.activeProject": { path: "C:/x" },
        "kedalion.agents.sections": { order: ["usage", "sessions", "tags"], collapsed: ["archived", "usage"], hidden: [], tools: ["a"] },
        "kedalion.agents.widths": { sidebar: 300, panel: 400 },
        "kedalion.agents.other": { a: 1 },
      },
    });
    expect(ui("kedalion.agents.activeProject")).toEqual({ path: "C:/x" });
    expect(ui("kedalion.agents.sections")).toEqual({ order: ["usage", "sessions"], collapsed: ["usage"], hidden: [] });
    expect(ui("kedalion.agents.widths")).toEqual({ sidebar: 300 });
    expect(ui("kedalion.agents.other")).toBeUndefined();
    await run("agents/ui-state.json", { values: { "kedalion.agents.widths": { sidebar: 9000 } } });
    expect(drops.map((d) => d.path)).toEqual(["agents/ui-state.json:kedalion.agents.widths"]);
  });

  test("trash: rows, files copied, source folder unchanged, repeat writes nothing", async () => {
    t.write("agents/trash/aaa.jsonl", "line");
    t.write("agents/trash/aaa/sub/note.txt", "note");
    const manifest = [
      { id: "aaa", agent: "claude", title: "T", originalPath: "C:/p/aaa.jsonl", trashedAt: 42 },
      { id: "../evil", originalPath: "C:/p/x", trashedAt: 1 },
    ];
    t.write("agents/trash/manifest.json", manifest);
    const before = readdirSync(join(t.home, "agents/trash")).sort();
    const first = await run("agents/trash/manifest.json", manifest);
    expect(first).toEqual({ read: 2, written: 1, skipped: 1 });
    expect(rows("select * from trash")).toEqual([{ id: "aaa", account: "claude", title: "T", original_path: "C:/p/aaa.jsonl", trashed_at: 42 }]);
    expect(readFileSync(join(t.home, "agents-trash/aaa.jsonl"), "utf8")).toBe("line");
    expect(readFileSync(join(t.home, "agents-trash/aaa/sub/note.txt"), "utf8")).toBe("note");
    expect(readdirSync(join(t.home, "agents/trash")).sort()).toEqual(before);
    expect(existsSync(join(t.home, "agents/trash/aaa.jsonl"))).toBe(true);
    expect((await run("agents/trash/manifest.json", manifest)).written).toBe(0);
  });

  test("budgets: global and project limits become month and day rows", async () => {
    const json = { version: 1, global: { monthly: 100, daily: 5 }, projects: { "C:\\W\\P": { monthly: 20 } }, fired: { "x|daily|80": "2026-01-01" } };
    expect((await run("agents/budgets.json", json)).written).toBe(3);
    expect(rows("select account, project, amount, currency, period, reset_day, warn_at, crit_at from budget order by period, project")).toEqual([
      { account: "", project: null, amount: 5, currency: "USD", period: "day", reset_day: 1, warn_at: 80, crit_at: 100 },
      { account: "", project: null, amount: 100, currency: "USD", period: "month", reset_day: 1, warn_at: 80, crit_at: 100 },
      { account: "", project: "c:/w/p", amount: 20, currency: "USD", period: "month", reset_day: 1, warn_at: 80, crit_at: 100 },
    ]);
    expect((await run("agents/budgets.json", json)).written).toBe(0);
  });

  test("statusline: copied to statusline/state.json, an existing account is kept", async () => {
    const file = join(t.home, "statusline", "state.json");
    mkdirSync(join(t.home, "statusline"), { recursive: true });
    t.write("statusline/state.json", { keep: { previous: null, command: "mine" } });
    const json = {
      keep: { previous: null, command: "old" },
      acc: { previous: { type: "command", command: "chained", padding: 1 }, command: "launcher acc" },
      broken: "x",
    };
    expect(await run("agents/statusline.json", json)).toEqual({ read: 3, written: 1, skipped: 2 });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      keep: { previous: null, command: "mine" },
      acc: { previous: { type: "command", command: "chained", padding: 1 }, command: "launcher acc" },
    });
    expect((await run("agents/statusline.json", json)).written).toBe(0);
  });

  test("browser favorites and targets", async () => {
    expect((await run("browser/favorites.json", ["https://a", "https://b", 5])).written).toBe(2);
    expect((await run("browser/favorites.json", ["https://a", "https://b", "https://c"])).written).toBe(1);
    expect(rows("select * from browser_favorite order by position")).toEqual([
      { position: 0, url: "https://a" },
      { position: 1, url: "https://b" },
      { position: 2, url: "https://c" },
    ]);
    const targets = { "https://o": { save: { text: "Save" }, go: { selector: "#go", label: "Go" }, empty: {} }, bad: 3 };
    expect(await run("browser/targets.json", targets)).toEqual({ read: 4, written: 2, skipped: 2 });
    expect(rows("select * from browser_target order by name")).toEqual([
      { origin: "https://o", name: "go", text: null, selector: "#go", label: "Go" },
      { origin: "https://o", name: "save", text: "Save", selector: null, label: null },
    ]);
    expect((await run("browser/targets.json", targets)).written).toBe(0);
  });
});
