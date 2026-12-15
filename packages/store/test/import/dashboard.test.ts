import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Db } from "@kedalion/core/ports";
import { dashboardImportSources } from "../../src/import/dashboard";
import type { Counts, ImportContext, ImportHelpers, ImportSource } from "../../src/import/types";
import { fakeVault, importDb, tempHome, type FakeVault, type TempHome } from "./helpers";

const DDL = `
CREATE TABLE dashboard_layout (id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL DEFAULT '', PRIMARY KEY (id, kind));
CREATE TABLE dashboard_connection (id TEXT NOT NULL PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, base_url TEXT NOT NULL DEFAULT '', user TEXT, token_ref TEXT);
CREATE TABLE ui_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE daily (kind TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, label TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (kind, id));
CREATE TABLE meeting (position INTEGER NOT NULL PRIMARY KEY, name TEXT NOT NULL DEFAULT '', spoken_day TEXT NOT NULL DEFAULT '');
CREATE TABLE note_template (id TEXT NOT NULL PRIMARY KEY, name TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0);
CREATE TABLE ticket (id TEXT NOT NULL PRIMARY KEY, kind TEXT NOT NULL, key TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL DEFAULT '');
CREATE TABLE fx_updates (pair TEXT NOT NULL, at INTEGER NOT NULL, value REAL NOT NULL, live INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (pair, at));
CREATE TABLE timesheet_slot (file TEXT NOT NULL, source TEXT NOT NULL, ts_minute INTEGER NOT NULL, ticket TEXT NOT NULL DEFAULT '', minutes INTEGER NULL, session_path TEXT NULL, UNIQUE (file, ts_minute, ticket));
INSERT INTO note_template (id, name, body, position) VALUES ('example', 'Example', 'x', 0);
`;

const KINDS: Record<string, { fields: string[]; secrets: string[] }> = {
  "exchange-rate": { fields: ["base", "quote", "apiKey"], secrets: ["apiKey"] },
  "github-prs": { fields: ["mode", "ticketPattern"], secrets: [] },
  spellcheck: { fields: ["language"], secrets: [] },
  tickets: { fields: ["ticketPattern", "environment"], secrets: [] },
};

function helpers(): ImportHelpers {
  return {
    parseConfig: (value) => ({ ok: true, value }),
    configKeys: () => [],
    approvalHashes: () => [],
    panel(kind) {
      const k = KINDS[kind];
      if (!k) return undefined;
      return {
        secretKeys: k.secrets,
        clean: (config) => {
          const src = (config ?? {}) as Record<string, unknown>;
          return Object.fromEntries(Object.entries(src).filter(([key]) => k.fields.includes(key)));
        },
      };
    },
  };
}

let home: TempHome;
let db: Db;
let vault: FakeVault;
let config: Record<string, unknown>;
let seed: Record<string, unknown>;
let ids: Map<string, string>;
let drops: { path: string; message: string }[];
let counter: number;
const NOW = new Date(2026, 11, 11, 10, 0, 0).getTime();

beforeEach(() => {
  home = tempHome();
  db = importDb(home.home);
  db.exec(DDL);
  vault = fakeVault();
  config = {};
  seed = {};
  ids = new Map();
  drops = [];
  counter = 0;
});

afterEach(() => {
  db.close();
  home.cleanup();
});

function ctx(): ImportContext {
  return {
    db,
    home: home.home,
    from: home.home,
    vault,
    helpers: helpers(),
    now: () => NOW,
    secret: () => undefined,
    seed,
    config,
    ids: { set: (kind, o, n) => void ids.set(`${kind}:${o}`, n), get: (kind, o) => ids.get(`${kind}:${o}`) },
    drop: (path, message) => void drops.push({ path, message }),
    newId: () => String(++counter).padStart(12, "0"),
  };
}

const source = (id: string): ImportSource => {
  const s = dashboardImportSources().find((x) => x.id === id);
  if (!s) throw new Error(`no source ${id}`);
  return s;
};

async function run(id: string, json: unknown): Promise<Counts> {
  const writer = await source(id).prepare(json, ctx());
  return db.transaction(() => writer());
}

const rows = (sql: string) => db.all<Record<string, unknown>>(sql);

describe("dashboard import", () => {
  test("lists the nine sources", () => {
    expect(dashboardImportSources().map((s) => s.id)).toEqual([
      "settings.json#layouts",
      "settings.json#connections",
      "grid/connections.json",
      "grid/daily.json",
      "grid/meeting.json",
      "grid/ticket-note-templates.json",
      "grid/tickets.json",
      "grid/timesheet.json",
      "grid/fx-history.json",
    ]);
    expect(source("settings.json#layouts").config).toBe(true);
  });

  test("layouts and presets: unknown panel dropped, vault refs, spellcheck server, seeded defaults", async () => {
    seed = { "dashboard.panelDefaults": { ticketPattern: "ABC-\\d+", quote: "EUR" } };
    const settings = {
      dashboardLayouts: {
        active: "l2",
        layouts: [
          { id: "l1", name: "One", items: [{ id: "a", kind: "spotify", x: 0, y: 0, w: 4, h: 4 }] },
          {
            id: "l2",
            name: "Two",
            items: [
              { id: "fx", kind: "exchange-rate", x: 0, y: 0, w: 4, h: 4, title: "Rates", config: { base: "USD", apiKey: "k-123", junk: 1 } },
              { id: "sp", kind: "spellcheck", x: 4, y: 0, w: 4, h: 4, config: { server: "http://spell.test", language: "en" } },
              { id: "pr", kind: "github-prs", x: 0, y: 4, w: 4, h: 4, collapsed: true },
            ],
          },
        ],
      },
      dashboardPresets: [
        { id: "p1", name: "Fx", kind: "exchange-rate", w: 4, h: 4, config: { apiKey: "p-key" } },
        { id: "p2", name: "Bad", kind: "spotify", w: 4, h: 4 },
      ],
      gridLayout: { x: 1 },
    };
    const counts = await run("settings.json#layouts", settings);
    expect(counts.skipped).toBe(2);
    const layouts = rows("SELECT id, kind, name, position, active FROM dashboard_layout ORDER BY kind, position");
    expect(layouts).toEqual([
      { id: "l1", kind: "layout", name: "One", position: 0, active: 0 },
      { id: "l2", kind: "layout", name: "Two", position: 1, active: 1 },
      { id: "p1", kind: "preset", name: "Fx", position: 0, active: 0 },
    ]);
    const l2 = JSON.parse((rows("SELECT body FROM dashboard_layout WHERE id = 'l2'")[0] as { body: string }).body);
    expect(l2).toHaveLength(3);
    expect(l2[0].config).toEqual({ base: "USD", apiKey: { $vault: "dashboardPanels:l2:fx:apiKey" }, quote: "EUR" });
    expect(l2[0].title).toBe("Rates");
    expect(l2[1].config).toEqual({ language: "en" });
    expect(l2[2].collapsed).toBe(true);
    expect(l2[2].config).toEqual({ ticketPattern: "ABC-\\d+" });
    expect(vault.items.get("dashboardPanels:l2:fx:apiKey")).toBe("k-123");
    expect(vault.items.get("dashboardPresets:p1:apiKey")).toBe("p-key");
    const ledger = rows("SELECT value FROM ui_state WHERE key = 'kedalion.dashboard.secretRefs'")[0] as { value: string };
    expect(JSON.parse(ledger.value)).toEqual({ refs: ["dashboardPanels:l2:fx:apiKey", "dashboardPresets:p1:apiKey"] });
    expect((config.dashboard as { spellcheck: { server: string } }).spellcheck.server).toBe("http://spell.test");
    expect(drops.map((d) => d.path).sort()).toEqual(["settings.json:dashboardLayouts.l1.a", "settings.json:dashboardPresets.p2"]);
    expect(JSON.stringify(drops)).not.toContain("k-123");
  });

  test("a layout item config maps environment ids through the id map", async () => {
    ids.set("environment:old", "new");
    await run("settings.json#layouts", { dashboardLayouts: { active: "l", layouts: [{ id: "l", name: "L", items: [{ id: "t", kind: "tickets", x: 0, y: 0, w: 4, h: 4, config: { environment: "old" } }] }] } });
    const body = JSON.parse((rows("SELECT body FROM dashboard_layout")[0] as { body: string }).body);
    expect(body[0].config).toEqual({ environment: "new" });
  });

  test("connections: token to the vault, ids kept by name, duplicates renamed", async () => {
    const json = [
      { id: "c1", type: "github", name: "Work", baseUrl: "", token: "tok-1" },
      { id: "c2", type: "jira", name: "Jira", baseUrl: "https://x.example/", user: "me", token: "tok-2" },
      { id: "c3", type: "github", name: "Work", baseUrl: "https://ghe.example", token: "" },
      { id: "c4", type: "other", name: "Bad" },
    ];
    const first = await run("grid/connections.json", json);
    expect(first).toEqual({ read: 4, written: 3, skipped: 1 });
    const out = rows("SELECT id, type, name, position, base_url, user, token_ref FROM dashboard_connection ORDER BY position");
    expect(out).toEqual([
      { id: "000000000001", type: "github", name: "Work", position: 1, base_url: "https://api.github.com", user: null, token_ref: "dashboardConnections:000000000001:token" },
      { id: "000000000002", type: "jira", name: "Jira", position: 2, base_url: "https://x.example", user: "me", token_ref: "dashboardConnections:000000000002:token" },
      { id: "000000000003", type: "github", name: "Work (2)", position: 3, base_url: "https://ghe.example", user: null, token_ref: null },
    ]);
    expect(vault.items.get("dashboardConnections:000000000001:token")).toBe("tok-1");
    counter = 100;
    await run("grid/connections.json", json);
    expect(rows("SELECT id FROM dashboard_connection")).toHaveLength(3);
  });

  test("settings connections use the same shape", async () => {
    await run("settings.json#connections", { connections: [{ id: "a", type: "todoist", name: "T", token: "t" }] });
    expect(rows("SELECT type, base_url FROM dashboard_connection")).toEqual([{ type: "todoist", base_url: "https://api.todoist.com/api/v1" }]);
  });

  test("daily", async () => {
    const json = {
      todos: [{ id: "t1", text: "a", done: true }, { id: "t2", text: " " }],
      scratch: "notes",
      snippets: [{ id: "s1", label: "L", text: "body" }],
    };
    const c = await run("grid/daily.json", json);
    expect(c).toEqual({ read: 4, written: 3, skipped: 1 });
    expect(rows("SELECT kind, id, label, text, done FROM daily ORDER BY kind, id")).toEqual([
      { kind: "scratch", id: "scratch", label: "", text: "notes", done: 0 },
      { kind: "snippet", id: "s1", label: "L", text: "body", done: 0 },
      { kind: "todo", id: "t1", label: "", text: "a", done: 1 },
    ]);
    await run("grid/daily.json", json);
    expect(rows("SELECT * FROM daily")).toHaveLength(3);
  });

  test("meeting spoken_day only when marked and reset today", async () => {
    await run("grid/meeting.json", { names: ["Ann", "Bob"], spoken: { Ann: true }, lastReset: "2026-12-11" });
    expect(rows("SELECT position, name, spoken_day FROM meeting ORDER BY position")).toEqual([
      { position: 0, name: "Ann", spoken_day: "2026-12-11" },
      { position: 1, name: "Bob", spoken_day: "" },
    ]);
    await run("grid/meeting.json", { names: ["Ann"], spoken: { Ann: true }, lastReset: "2026-12-10" });
    expect(rows("SELECT name, spoken_day FROM meeting")).toEqual([{ name: "Ann", spoken_day: "" }]);
  });

  test("note templates replace every row", async () => {
    await run("grid/ticket-note-templates.json", { templates: [{ id: "mine", name: "Mine", body: "b" }, { id: "", name: "x" }] });
    expect(rows("SELECT id, name, body, position FROM note_template")).toEqual([{ id: "mine", name: "Mine", body: "b", position: 0 }]);
  });

  test("tickets: pcr becomes reference, memory and ignored rows", async () => {
    const json = {
      tickets: [{ id: "u1", key: "AB-1", description: "d", status: "doing", autoMove: null, order: 2, pcr: "163", podLinks: ["p"], aliases: ["AB-2"] }],
      autoMoveMemory: { "AB-1": ["a", "b"] },
      ignored: ["ZZ-9"],
    };
    await run("grid/tickets.json", json);
    const out = rows("SELECT id, kind, key, position, body FROM ticket ORDER BY id");
    expect(out.map((r) => r.id)).toEqual(["ignored:ZZ-9", "memory:AB-1", "u1"]);
    const t = JSON.parse(out[2]!.body as string);
    expect(t.reference).toBe("163");
    expect(t.pcr).toBeUndefined();
    expect(out[2]!.position).toBe(2);
    expect(JSON.parse(out[1]!.body as string)).toEqual(["a", "b"]);
    await run("grid/tickets.json", json);
    expect(rows("SELECT id FROM ticket")).toHaveLength(3);
  });

  test("timesheet days become one import row per ticket and day", async () => {
    const json = { days: { "2026-12-10": { "AB-1": { hours: 1.5, commits: 0 }, "AB-2": { minutes: 30 } }, bad: {} }, week: "x", lockedDays: [] };
    const c = await run("grid/timesheet.json", json);
    expect(c.written).toBe(2);
    const out = rows("SELECT file, source, ts_minute, ticket, minutes, session_path FROM timesheet_slot ORDER BY ticket");
    const start = Math.floor(new Date(2026, 11, 10).getTime() / 60000);
    expect(out).toEqual([
      { file: "import:2026-12-10", source: "import", ts_minute: start, ticket: "AB-1", minutes: 90, session_path: null },
      { file: "import:2026-12-10", source: "import", ts_minute: start, ticket: "AB-2", minutes: 30, session_path: null },
    ]);
    await run("grid/timesheet.json", json);
    expect(rows("SELECT * FROM timesheet_slot")).toHaveLength(2);
  });

  test("fx history keeps the last update of each local day", async () => {
    const d = (h: number, day = 10) => new Date(2026, 11, day, h, 0, 0).toISOString();
    const json = {
      "USD/EUR": {
        updates: [
          { at: d(9), value: 0.9, change: 1, percent: 1 },
          { at: d(17), value: 0.92, live: true, change: 1, percent: 1 },
          { at: d(8, 11), value: 0.93, change: 1, percent: 1 },
          { at: "nope", value: 1 },
        ],
        dates: ["x"],
        values: [1],
      },
    };
    const c = await run("grid/fx-history.json", json);
    expect(c).toEqual({ read: 4, written: 2, skipped: 2 });
    expect(rows("SELECT pair, at, value, live FROM fx_updates ORDER BY at")).toEqual([
      { pair: "USD/EUR", at: Date.parse(d(17)), value: 0.92, live: 1 },
      { pair: "USD/EUR", at: Date.parse(d(8, 11)), value: 0.93, live: 0 },
    ]);
    await run("grid/fx-history.json", json);
    expect(rows("SELECT * FROM fx_updates")).toHaveLength(2);
  });

  test("a repeated layouts run writes no second row", async () => {
    const settings = { dashboardLayouts: { active: "l", layouts: [{ id: "l", name: "L", items: [] }] }, dashboardPresets: [] };
    await run("settings.json#layouts", settings);
    await run("settings.json#layouts", settings);
    expect(rows("SELECT * FROM dashboard_layout")).toHaveLength(1);
  });
});
