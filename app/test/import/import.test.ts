import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRegistry } from "@kedalion/core";
import type { Db } from "@kedalion/core/ports";
import { openDb } from "@kedalion/platform/sqlite";
import { createStore } from "@kedalion/store";
import { markImport, runPendingImport } from "@kedalion/store/import/index";
import type { ImportReport, VaultWriter } from "@kedalion/store/import/types";
import { appModules } from "../../server/compose";
import { createImportHelpers } from "../../server/import-helpers";
import type { App } from "../../server/types";
import { crashStop, start, tempHome, type Started } from "../integration/harness";

setDefaultTimeout(60_000);

const hex = (c: string) => c.repeat(64);
const enc = (value: string) => Buffer.from(`enc:${value}`, "utf8").toString("base64");
const decrypt = (blob: Uint8Array): Uint8Array | undefined => {
  const s = Buffer.from(blob).toString("utf8");
  return s.startsWith("enc:") ? Buffer.from(s.slice(4), "utf8") : undefined;
};

const FIXTURE: Record<string, unknown> = {
  "projects.json": { projects: [{ id: "p1", name: "Alpha", path: "/work/alpha" }, { id: "p2", name: "Beta", path: "/work/beta" }], hidden: [] },
  "editors.json": { vscode: "/opt/code", intellij: "" },
  "file-dialog.json": { last: { untitled: "/a", open: "/b" }, recents: ["/r/1", "/r/2"] },
  "window.json": { left: 10, top: 20, right: 1010, bottom: 720, maximized: false },
  "popout-agents.json": { left: 0, top: 0, right: 400, bottom: 300, maximized: false },
  "dbConnections.json": { version: 1, items: [{ id: "c1", name: "Main", url: "db:thin:@h:1521/s", user: "u", password: { ref: "dbConnections:c1:password" } }] },
  "environments.json": {
    version: 1,
    items: [{ id: "e1", name: "Dev", vars: [{ name: "baseUrl", value: "https://api.example.com", secret: false, enabled: true }, { name: "token", value: "", secret: true, enabled: true, set: true }] }],
  },
  "sql-history.json": [{ id: "h1", connectionId: "c1", sql: "select 1 from dual", at: 100, ms: 1 }],
  "rest-history.json": [{ id: "r1", at: 5, method: "GET", url: "https://h.example/x?token=abc", status: 200, ms: 3, draft: { headers: [] } }],
  "secrets.json": {
    version: 1,
    items: {
      "dbConnections:c1:password": enc("db-secret"),
      "environments:e1:secrets": enc(JSON.stringify({ token: "env-secret" })),
      "orphan:x:y": enc("orphan-secret"),
      "broken:x:y": "bm90LWVuY3J5cHRlZA==",
    },
  },
  "settings.json": {
    zoom: 1.5,
    general: { startScreen: "explorer", bogusKey: 1 },
    dashboardLayouts: {
      active: "l1",
      layouts: [
        {
          id: "l1",
          name: "Main",
          items: [
            { id: "fx", kind: "exchange-rate", x: 0, y: 0, w: 4, h: 8, config: { base: "USD", apiKey: "panel-secret" } },
            { id: "sp", kind: "spotify", x: 4, y: 0, w: 4, h: 4 },
          ],
        },
      ],
    },
    dashboardPresets: [],
  },
  "grid/daily.json": { todos: [{ id: "t1", text: "a", done: true }], scratch: "notes", snippets: [] },
  "grid/meeting.json": { names: ["Ann", "Bob"], spoken: {}, lastReset: "2020-01-01" },
  "grid/ticket-note-templates.json": { templates: [{ id: "mine", name: "Mine", body: "b" }] },
  "grid/tickets.json": { tickets: [{ id: "u1", key: "AB-1", description: "d", status: "doing", order: 1, pcr: "163" }], autoMoveMemory: {}, ignored: ["ZZ-9"] },
  "grid/timesheet.json": { days: { "2026-12-10": { "AB-1": { minutes: 30 } } } },
  "grid/connections.json": [{ id: "g1", type: "github", name: "Work", baseUrl: "", token: "" }],
  "agents/projects.json": { projects: [{ id: "a", name: "A", path: "/work/alpha" }], hidden: [] },
  "agents/tree.json": { folders: [{ id: "f1", name: "Group", projects: ["p1"] }], topOrder: [], sessionOrder: {}, collapsed: [], sort: "recent", view: "normal" },
  "agents/seen.json": { s1: 5000 },
  "agents/session-state.json": { s1: { pinned: true, name: "Named" } },
  "agents/ui-state.json": { version: 1, values: { "kedalion.agents.widths": { sidebar: 300 } } },
  "agents/trash/manifest.json": [{ id: "aaa", agent: "claude", title: "T", originalPath: "/p/aaa.jsonl", trashedAt: 42 }],
  "agents/trash/aaa.jsonl": "line",
  "agents/budgets.json": { version: 1, global: { monthly: 100 }, projects: {}, fired: {} },
  "agents/statusline.json": { acc: { previous: null, command: "launcher acc" } },
  "agents/approved-hooks.json": { sha256: [hex("a")] },
  "browser/favorites.json": ["https://a.example"],
  "browser/targets.json": { "https://o.example": { save: { text: "Save" } } },
  "grid/fx-history.json": "{ not json",
};

function writeFixture(dir: string): void {
  for (const [rel, content] of Object.entries(FIXTURE)) {
    const file = join(dir, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  }
}

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), base) : [join(dir, e.name).slice(base.length + 1)]));
}

function snapshot(dir: string): Record<string, { bytes: string; mtime: number }> {
  return Object.fromEntries(walk(dir).map((rel) => [rel, { bytes: readFileSync(join(dir, rel)).toString("base64"), mtime: statSync(join(dir, rel)).mtimeMs }]));
}

function dump(db: Db): Record<string, string[]> {
  const tables = db.all<{ name: string }>("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name != 'app_state' order by name");
  return Object.fromEntries(tables.map((t) => [t.name, db.all<Record<string, unknown>>(`select * from "${t.name}"`).map((r) => JSON.stringify(r)).sort()]));
}

let root: string;
let src: string;
let home: string;
let db: Db;
let vault: VaultWriter & { items: Map<string, string> };
const registry = createRegistry(appModules());
const helpers = createImportHelpers({ registry } as unknown as App);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kd-import-fixture-"));
  src = join(root, "old");
  home = join(root, "new");
  mkdirSync(src);
  mkdirSync(home);
  writeFixture(src);
  const store = createStore({ home, knownVersion: registry.migrations.length });
  db = store.open(join(home, "kedalion.db"));
  store.migrate(db, registry.migrations, { beforePending() {} });
  const items = new Map<string, string>();
  vault = {
    items,
    get: async (ref) => items.get(ref),
    set: async (ref, value) => void items.set(ref, value),
  };
});

afterEach(() => {
  try {
    db.close();
  } catch {}
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const options = () => ({ db, home, vault, helpers, now: () => 1_000, decrypt });

async function runImport(): Promise<ImportReport> {
  markImport(db, { from: src });
  const r = await runPendingImport(options());
  if (!r.ran) throw new Error(`import did not run: ${r.reason}`);
  return r.report;
}

const count = (sql: string) => db.get<{ n: number }>(sql)?.n;

describe("fixture home import", () => {
  test("every source lands, the manifest counts it, the sources stay untouched", async () => {
    const before = snapshot(src);
    const report = await runImport();
    expect(snapshot(src)).toEqual(before);

    const bySource = Object.fromEntries(report.sources.map((s) => [s.source, { read: s.read, written: s.written, skipped: s.skipped }]));
    const one = { read: 1, written: 1, skipped: 0 };
    const none = { read: 0, written: 0, skipped: 0 };
    expect(bySource).toEqual({
      "projects.json": { read: 2, written: 2, skipped: 0 },
      "editors.json": one,
      "file-dialog.json": { read: 3, written: 3, skipped: 0 },
      "window.json": one,
      "popout-agents.json": one,
      "dbConnections.json": one,
      "environments.json": one,
      "sql-history.json": one,
      "rest-history.json": one,
      "settings.json": { read: 5, written: 2, skipped: 3 },
      "settings.json#layouts": { read: 3, written: 1, skipped: 1 },
      "settings.json#connections": none,
      "grid/connections.json": one,
      "grid/daily.json": { read: 2, written: 2, skipped: 0 },
      "grid/meeting.json": { read: 2, written: 2, skipped: 0 },
      "grid/ticket-note-templates.json": one,
      "grid/tickets.json": { read: 2, written: 2, skipped: 0 },
      "grid/timesheet.json": one,
      "grid/fx-history.json": none,
      "agents/projects.json": one,
      "agents/tree.json": { read: 3, written: 3, skipped: 0 },
      "agents/seen.json": one,
      "agents/session-state.json": one,
      "agents/ui-state.json": one,
      "agents/trash/manifest.json": one,
      "agents/budgets.json": one,
      "agents/statusline.json": one,
      "browser/favorites.json": one,
      "browser/targets.json": one,
    });

    expect(db.all("select path, name from projects order by position")).toEqual([
      { path: "/work/alpha", name: "Alpha" },
      { path: "/work/beta", name: "Beta" },
    ]);
    expect(count("select count(*) as n from sql_connection")).toBe(1);
    expect(count("select count(*) as n from rest_environment")).toBe(1);
    expect(count("select count(*) as n from sql_log")).toBe(1);
    expect(count("select count(*) as n from http_log")).toBe(1);
    expect(count("select count(*) as n from ticket")).toBe(2);
    expect(count("select count(*) as n from timesheet_slot")).toBe(1);
    expect(count("select count(*) as n from browser_favorite")).toBe(1);
    expect(count("select count(*) as n from trash")).toBe(1);
    expect(count("select count(*) as n from fx_updates")).toBe(0);

    const connId = db.get<{ id: string }>("select id from sql_connection")!.id;
    const envId = db.get<{ id: string }>("select id from rest_environment")!.id;
    expect(vault.items.get(`dbConnections:${connId}:password`)).toBe("db-secret");
    expect(vault.items.get(`environments:${envId}:token`)).toBe("env-secret");
    expect(vault.items.get("orphan:x:y")).toBe("orphan-secret");
    expect(vault.items.get("dashboardPanels:l1:fx:apiKey")).toBe("panel-secret");
    expect(vault.items.has("broken:x:y")).toBe(false);

    const config = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
    expect(config.appearance.zoom).toBe(1.5);
    expect(config.general.startScreen).toBe("explorer");

    const paths = report.dropped.map((d) => d.path);
    expect(paths).toContain("secrets.json:broken:x:y");
    expect(paths).toContain("grid/fx-history.json");
    expect(paths).toContain("settings.json:dashboardLayouts.l1.sp");
    expect(report.unreadableSecrets).toBe(1);

    const written = JSON.parse(readFileSync(join(home, "migration-report.json"), "utf8")) as ImportReport;
    expect(written.sources.length).toBe(report.sources.length);
    const text = readFileSync(join(home, "migration-report.json"), "utf8");
    for (const secret of ["db-secret", "env-secret", "orphan-secret", "panel-secret"]) expect(text).not.toContain(secret);

    expect(readFileSync(join(home, "agents", "approved-hooks.json"), "utf8")).toContain(hex("a"));
  });

  test("a second run changes nothing", async () => {
    await runImport();
    const rows = dump(db);
    const target = snapshot(home);
    const items = new Map(vault.items);
    const again = await runImport();
    expect(again.sources.every((s) => s.written === 0)).toBe(true);
    expect(dump(db)).toEqual(rows);
    expect(new Map(vault.items)).toEqual(items);
    const after = snapshot(home);
    delete after["migration-report.json"];
    delete target["migration-report.json"];
    for (const k of Object.keys(after)) if (k.startsWith("kedalion.db")) delete after[k];
    for (const k of Object.keys(target)) if (k.startsWith("kedalion.db")) delete target[k];
    for (const k of Object.keys(after)) expect(after[k]?.bytes).toBe(target[k]?.bytes);
    expect(Object.keys(after).sort()).toEqual(Object.keys(target).sort());
  });

  test("a corrupt file is skipped and the rest imports", async () => {
    writeFileSync(join(src, "grid", "daily.json"), "{ broken");
    writeFileSync(join(src, "browser", "targets.json"), "[[[");
    const report = await runImport();
    const zero = (id: string) => report.sources.find((s) => s.source === id);
    expect(zero("grid/daily.json")).toMatchObject({ read: 0, written: 0 });
    expect(zero("browser/targets.json")).toMatchObject({ read: 0, written: 0 });
    expect(report.dropped.map((d) => d.path)).toEqual(expect.arrayContaining(["grid/daily.json", "browser/targets.json"]));
    expect(count("select count(*) as n from daily")).toBe(0);
    expect(count("select count(*) as n from browser_target")).toBe(0);
    expect(count("select count(*) as n from projects")).toBe(2);
    expect(count("select count(*) as n from ticket")).toBe(2);
  });
});

describe("import through run()", () => {
  const live: Started[] = [];
  let kd: { home: string; remove(): void };
  beforeEach(() => {
    kd = tempHome();
  });
  afterEach(async () => {
    for (const s of live.splice(0)) {
      try {
        await crashStop(s);
      } catch {}
    }
    kd.remove();
  });

  test("a pending import runs at the importer step and the start continues", async () => {
    const first = await start(kd.home);
    expect(await first.app.host.quit?.("user")).toBe(true);
    writeFileSync(join(kd.home, "projects.json"), JSON.stringify(FIXTURE["projects.json"]));
    writeFileSync(join(kd.home, "editors.json"), JSON.stringify(FIXTURE["editors.json"]));
    const raw = openDb(join(kd.home, "kedalion.db"));
    raw.run("insert into app_state (key, value) values ('import.pending', '1') on conflict(key) do update set value = excluded.value");
    raw.close();

    const s = await start(kd.home);
    live.push(s);
    expect(s.result.boot.status).toBe("started");
    expect(s.app.db().all("select path from projects order by position")).toEqual([{ path: "/work/alpha" }, { path: "/work/beta" }]);
    expect(s.app.db().all("select id from editors")).toEqual([{ id: "vscode" }]);
    const report = JSON.parse(readFileSync(join(kd.home, "migration-report.json"), "utf8")) as ImportReport;
    expect(report.sources.find((x) => x.source === "projects.json")).toMatchObject({ read: 2, written: 2, skipped: 0 });
    const state = s.app.db().all<{ key: string }>("select key from app_state where key like 'import.%' and key <> 'import.ids'");
    expect(state).toEqual([]);
  });
});
