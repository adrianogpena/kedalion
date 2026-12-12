import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Db } from "@kedalion/core/ports";
import { dataMigration1 } from "../../../data/src/migrations";
import { coreDataSources } from "../../src/import/core-data";
import type { Counts, ImportContext } from "../../src/import/types";
import { fakeHelpers, fakeVault, importDb, tempHome, type FakeVault, type TempHome } from "./helpers";

let t: TempHome;
let db: Db;
let vault: FakeVault;
let secrets: Record<string, string>;
let ids: Map<string, string>;
let counter = 0;

beforeEach(() => {
  t = tempHome();
  db = importDb(t.home);
  dataMigration1.up(db);
  vault = fakeVault();
  secrets = {};
  ids = new Map();
  counter = 0;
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
    vault,
    helpers: fakeHelpers(),
    now: () => 1000,
    secret: (ref) => secrets[ref],
    seed: {},
    config: {},
    ids: {
      set: (kind, oldId, newId) => void ids.set(`${kind}:${oldId}`, newId),
      get: (kind, oldId) => ids.get(`${kind}:${oldId}`),
    },
    drop: () => {},
    newId: () => (++counter).toString(16).padStart(12, "0"),
  };
}

async function run(id: string, json: unknown): Promise<Counts> {
  const source = coreDataSources().find((s) => s.id === id);
  if (!source) throw new Error(`no source ${id}`);
  const write = await source.prepare(json, ctx());
  return db.transaction(write);
}

describe("projects", () => {
  test("imports, fills ids and keeps them on a changed second run", async () => {
    const first = await run("projects.json", { projects: [{ id: "a", name: "One", path: "C:\\Work\\One" }, { id: "b", name: "Two", path: "/work/two" }], hidden: [] });
    expect(first).toEqual({ read: 2, written: 2, skipped: 0 });
    const idOne = ids.get("project:a");
    expect(idOne).toMatch(/^[0-9a-f]{12}$/);
    const second = await run("projects.json", [{ id: "z", name: "Renamed", path: "C:/Work/One/" }, { id: "c", name: "Three", path: "/work/three" }]);
    expect(second.written).toBe(1);
    expect(ids.get("project:z")).toBe(idOne);
    const rows = db.all<{ id: string; name: string; position: number }>("select id, name, position from projects order by position");
    expect(rows.map((r) => r.name)).toEqual(["One", "Two", "Three"]);
  });

  test("reads the {version, items} file of the old app", async () => {
    const c = await run("projects.json", { version: 1, items: [{ id: "a", name: "Library", path: "C:\\Users\\x\\.library" }] });
    expect(c).toEqual({ read: 1, written: 1, skipped: 0 });
    expect(db.all("select name from projects")).toEqual([{ name: "Library" }]);
  });

  test("hidden projects are skipped", async () => {
    const c = await run("projects.json", { projects: [{ id: "a", name: "One", path: "/x/one" }], hidden: ["/x/one"] });
    expect(c).toEqual({ read: 1, written: 0, skipped: 1 });
  });
});

test("editors keeps only the two known exe paths", async () => {
  await run("editors.json", { vscode: "C:\\code.exe", intellij: "", other: "x" });
  expect(db.all("select id, path from editors")).toEqual([{ id: "vscode", path: "C:\\code.exe" }]);
  await run("editors.json", { vscode: "D:\\code.exe", intellij: "D:\\idea.exe" });
  expect(db.all("select id from editors order by id")).toEqual([{ id: "intellij" }, { id: "vscode" }]);
});

test("file-dialog renames purposes and caps recents at 10", async () => {
  const recents = Array.from({ length: 14 }, (_, i) => `/r/${i}`);
  await run("file-dialog.json", { last: { untitled: "/a", "rest-response": "/b", open: "/c" }, recents });
  const kv = Object.fromEntries(db.all<{ key: string; value: string }>("select key, value from file_dialog").map((r) => [r.key, r.value]));
  expect(kv["last.untitled-save"]).toBe("/a");
  expect(kv["last.http-save"]).toBe("/b");
  expect(kv["last.open"]).toBe("/c");
  expect(JSON.parse(kv.recents as string)).toEqual(recents.slice(0, 10));
});

test("window.json becomes the main row; popout-agents keeps only the size and no open flag", async () => {
  await run("window.json", { left: 10, top: 20, right: 1010, bottom: 720, maximized: true });
  await run("popout-agents.json", { left: 5, top: 6, right: 405, bottom: 306, maximized: false });
  expect(db.get("select x, y, w, h, maximized, kind from window_state where id = 'main'")).toEqual({ x: 10, y: 20, w: 1000, h: 700, maximized: 1, kind: "main" });
  expect(db.get("select x, y, w, h, kind, view, open from window_state where kind = 'popout'")).toEqual({ x: null, y: null, w: 400, h: 300, kind: "popout", view: "agents", open: 0 });
  await run("window.json", { left: 0, top: 0, right: 800, bottom: 600, maximized: false });
  expect(db.get("select w, maximized from window_state where id = 'main'")).toEqual({ w: 800, maximized: 0 });
});

describe("connections", () => {
  const file = (extra: object[] = []) => ({
    version: 1,
    items: [
      { id: "c1", name: "Prod", url: "oracle:thin:@h:1521/s", user: "u", password: { ref: "dbConnections:c1:password" } },
      { id: "c2", name: "Prod", url: "oracle:thin:@h2:1521/s", user: "u2" },
      ...extra,
    ],
  });

  test("assigns ids, de-duplicates names and re-keys the password", async () => {
    secrets["dbConnections:c1:password"] = "pw1";
    await run("dbConnections.json", file());
    const rows = db.all<{ id: string; name: string; password_ref: string | null; position: number; read_only_account: number }>(
      "select id, name, password_ref, position, read_only_account from sql_connection order by position",
    );
    expect(rows.map((r) => r.name)).toEqual(["Prod", "Prod (2)"]);
    const id = ids.get("connection:c1") as string;
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(rows[0]?.password_ref).toBe(`dbConnections:${id}:password`);
    expect(vault.items.get(`dbConnections:${id}:password`)).toBe("pw1");
    expect(rows[1]?.password_ref).toBeNull();
    expect(rows[0]?.read_only_account).toBe(0);
  });

  test("a second run with a changed file keeps ids", async () => {
    await run("dbConnections.json", file());
    const first = ids.get("connection:c1");
    const second = ids.get("connection:c2");
    ids.clear();
    await run("dbConnections.json", { items: [{ id: "n1", name: "Prod", url: "oracle:thin:@new:1521/s", user: "u" }, { id: "n2", name: "Prod", url: "x", user: "y" }, { id: "n3", name: "Test", url: "t", user: "t" }] });
    expect(ids.get("connection:n1")).toBe(first);
    expect(ids.get("connection:n2")).toBe(second);
    expect(db.get<{ n: number }>("select count(*) as n from sql_connection")?.n).toBe(3);
    expect(db.get<{ url: string }>("select url from sql_connection where id = ?", [first])?.url).toBe("oracle:thin:@new:1521/s");
  });

  test("an unreadable secret leaves the password unset", async () => {
    await run("dbConnections.json", file());
    expect(db.all("select id from sql_connection where password_ref is not null")).toEqual([]);
    expect(vault.items.size).toBe(0);
  });
});

describe("environments", () => {
  const env = (name: string) => ({
    id: "e1",
    name,
    vars: [
      { name: "baseUrl", value: "HTTPS://Api.Example.com:8443/v1", secret: false, enabled: true },
      { name: "token", value: "", secret: true, enabled: false, set: true },
      { name: "missing", value: "", secret: true, enabled: true },
    ],
  });

  test("splits the secret blob into one vault entry per variable and fills hosts", async () => {
    secrets["environments:e1:secrets"] = JSON.stringify({ token: "tk" });
    await run("environments.json", { version: 1, items: [env("Dev"), env("Dev")] });
    const id = ids.get("environment:e1") as string;
    expect(vault.items.get(`environments:${id}:token`)).toBe("tk");
    expect(vault.items.has(`environments:${id}:missing`)).toBe(false);
    const rows = db.all<{ name: string; hosts: string }>("select name, hosts from rest_environment order by position");
    expect(rows.map((r) => r.name)).toEqual(["Dev", "Dev (2)"]);
    expect(JSON.parse(rows[0]?.hosts as string)).toEqual(["api.example.com:8443"]);
    const vars = db.all<{ name: string; value: string; secret: number; enabled: number }>(
      "select name, value, secret, enabled from rest_variable where environment_id = ? order by position",
      [id],
    );
    expect(vars).toEqual([
      { name: "baseUrl", value: "HTTPS://Api.Example.com:8443/v1", secret: 0, enabled: 1 },
      { name: "token", value: "", secret: 1, enabled: 0 },
      { name: "missing", value: "", secret: 1, enabled: 1 },
    ]);
  });

  test("a second run with a changed file keeps the id", async () => {
    await run("environments.json", [env("Dev")]);
    const id = ids.get("environment:e1");
    await run("environments.json", [{ ...env("Dev"), vars: [{ name: "a", value: "1", secret: false, enabled: true }] }]);
    expect(ids.get("environment:e1")).toBe(id);
    expect(db.all("select name from rest_variable")).toEqual([{ name: "a" }]);
  });
});

describe("sql-history", () => {
  test("keeps the newest 500 reads and 500 writes and rewrites the connection id", async () => {
    await run("dbConnections.json", { items: [{ id: "c1", name: "A", url: "u", user: "x" }] });
    const entries: object[] = [];
    for (let i = 0; i < 520; i++) entries.push({ id: `r${i}`, connectionId: "c1", sql: `select ${i} from dual`, at: 10_000 - i, ms: 1 });
    for (let i = 0; i < 510; i++) entries.push({ id: `w${i}`, connectionId: "gone", sql: `-- c\nupdate t set a = ${i}`, at: 20_000 - i, ms: 2, rows: 1, error: i === 0 ? "boom" : undefined });
    await run("sql-history.json", entries);
    expect(db.get<{ n: number }>("select count(*) as n from sql_log where write = 0")?.n).toBe(500);
    expect(db.get<{ n: number }>("select count(*) as n from sql_log where write = 1")?.n).toBe(500);
    const read = db.get<{ connection_id: string; caller: string; source: string }>("select connection_id, caller, source from sql_log where write = 0 limit 1");
    expect(read).toEqual({ connection_id: ids.get("connection:c1") as string, caller: "", source: "ui" });
    expect(db.get<{ n: number }>("select count(*) as n from sql_log where write = 1 and connection_id = ''")?.n).toBe(500);
    expect(db.get("select 1 as x from sql_log where sql like '%select 519 %'")).toBeUndefined();
    await run("sql-history.json", entries);
    expect(db.get<{ n: number }>("select count(*) as n from sql_log")?.n).toBe(1000);
  });
});

describe("rest-history", () => {
  test("masks secrets in the URL and classifies the method", async () => {
    await run("rest-history.json", [
      { id: "1", at: 5, method: "POST", url: "https://u:pw@h/x?api_key=abc&q=1&{{k}}=2", status: 201, ms: 7, draft: { method: "POST", url: "", headers: [], body: "hello", bodyLang: "text" } },
      { id: "2", at: 6, method: "get", url: "https://h/y?token=zz", status: 0, ms: 0, draft: { headers: [] }, error: "badUrl" },
    ]);
    const rows = db.all<{ write: number; method: string; url: string; req_size: number; error: string | null; environment: string }>(
      "select write, method, url, req_size, error, environment from http_log order by at",
    );
    expect(rows).toEqual([
      { write: 1, method: "POST", url: "https://u:***@h/x?api_key=***&q=1&{{k}}=2", req_size: 5, error: null, environment: "" },
      { write: 0, method: "GET", url: "https://h/y?token=***", req_size: 0, error: "badUrl", environment: "" },
    ]);
  });
});
