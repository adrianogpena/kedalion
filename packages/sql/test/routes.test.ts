import { beforeEach, describe, expect, test } from "bun:test";
import { AppError } from "@kedalion/contract";
import { connectionsTestRoute, sqlRoutes } from "../src/routes";
import { sqlRouteDeps, sqlSessions } from "../src/host";
import { maskSql } from "../src/log";
import { SessionManager } from "../src/sessions";
import { createFakeDriver, oraError, type FakeDriver } from "./fake-connection";

let driver: FakeDriver;
let logged: any[];
let maxRows: number;
let saved: Record<string, any>;

const store = {
  connections: {
    get: (id: string) => saved[id],
    resolvePassword: async () => "pw",
  },
  sqlLog: { append: (row: unknown) => logged.push(row) },
};

beforeEach(() => {
  driver = createFakeDriver();
  logged = [];
  maxRows = 3;
  saved = { c1: { id: "c1", name: "Dev", url: "db/dev", user: "scott", password: { ref: "r" }, readOnlyAccount: false } };
  sqlRouteDeps.set({ store: () => store as never, maxRows: () => maxRows, warn: () => {} });
  sqlSessions.set(new SessionManager({ creds: async () => ({ connectString: "db", user: "scott", password: "pw", readOnlyAccount: false }), connect: driver.connect }));
});

const impl = (id: string) => sqlRoutes.find((r) => r.def.id === id)!;
const call = async (id: string, input: unknown, signal = new AbortController().signal) => {
  const r = impl(id);
  return r.handler(r.def.input.parse(input), { signal, req: {} as never });
};
async function collect(it: AsyncIterable<unknown>): Promise<any[]> {
  const out: any[] = [];
  for await (const v of it) out.push(v);
  return out;
}
const run = (input: Record<string, unknown>, signal?: AbortSignal) => call("data.sql.run", { connection: "c1", ...input }, signal) as Promise<AsyncIterable<unknown>>;

describe("data.sql.run", () => {
  test("stream lines: run id, columns, rows, truncated, log", async () => {
    driver.respond = () => [[1], [2], [3], [4], [5]];
    const lines = await collect(await run({ sql: "select c from t", runId: "r-1" }));
    expect(lines[0]).toEqual({ $run: "r-1" });
    expect(lines[1]).toEqual({ $columns: [{ name: "C", kind: "number" }] });
    expect(lines.slice(2, 5)).toEqual([[1], [2], [3]]);
    expect(lines[5]).toEqual({ $truncated: true });
    expect(lines[6]).toMatchObject({ kind: "info" });
    expect(lines[6].$log).toMatch(/^3 rows, \d+ ms, more rows exist/);
    expect(lines).toHaveLength(7);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ source: "ui", caller: "", write: false, connectionId: "c1", rows: 3, error: null });
  });

  test("a per-run maxRows lowers the setting, never raises it; exactly maxRows is not truncated", async () => {
    driver.respond = () => [[1], [2], [3], [4], [5]];
    const low = await collect(await run({ sql: "select c from t", maxRows: 2 }));
    expect(low.filter(Array.isArray)).toHaveLength(2);
    expect(low.some((l) => l.$truncated)).toBe(true);
    const high = await collect(await run({ sql: "select c from t", maxRows: 100 }));
    expect(high.filter(Array.isArray)).toHaveLength(3);
    driver.respond = () => [[1], [2], [3]];
    const exact = await collect(await run({ sql: "select c from t" }));
    expect(exact.some((l) => l.$truncated)).toBe(false);
    expect(exact.filter(Array.isArray)).toHaveLength(3);
  });

  test("a generated run id is returned and an id in use is refused", async () => {
    const lines = await collect(await run({ sql: "select 1 from dual" }));
    expect(lines[0].$run).toMatch(/^[\w-]{8,}$/);
    const held = await run({ sql: "select 1 from dual", runId: "dup" });
    const it = held[Symbol.asyncIterator]();
    await it.next();
    const second = await run({ sql: "select 1 from dual", runId: "dup" });
    await expect(second[Symbol.asyncIterator]().next()).rejects.toBeInstanceOf(AppError);
    await it.return?.(undefined);
  });

  test("DML, DDL and commit give log lines and are logged as writes", async () => {
    const dml = await collect(await run({ sql: "insert into t values (1)" }));
    expect(dml[1].$log).toMatch(/^1 row affected, \d+ ms\. Not committed\.$/);
    expect(await call("data.sql.status", { connection: "c1" })).toMatchObject({ connected: true, pending: true, busy: false });
    const end = await collect(await run({ sql: "commit" }));
    expect(end[1].$log).toMatch(/^Committed/);
    expect(await call("data.sql.status", { connection: "c1" })).toMatchObject({ pending: false });
    expect(logged.map((l) => [l.write, l.rows])).toEqual([[true, 1], [true, null]]);
  });

  test("a database error is an error log line and a failed log row; an empty statement is not sent", async () => {
    driver.respond = () => {
      throw oraError(942, "table or view does not exist");
    };
    const lines = await collect(await run({ sql: "select * from nope" }));
    expect(lines.at(-1)).toMatchObject({ kind: "error" });
    expect(lines.at(-1).$log).toContain("ORA-00942");
    expect(logged[0].error).toContain("ORA-00942");
    logged = [];
    const empty = await collect(await run({ sql: " ; " }));
    expect(empty).toEqual([{ $run: expect.any(String) }, { $log: "Nothing to run.", kind: "info" }]);
    expect(logged).toHaveLength(0);
  });

  test("a login failure ends the stream with an error, not a log line", async () => {
    driver.failConnect = oraError(1017, "invalid username/password");
    const it = (await run({ sql: "select 1 from dual" }))[Symbol.asyncIterator]();
    expect((await it.next()).value).toMatchObject({ $run: expect.any(String) });
    await expect(it.next()).rejects.toMatchObject({ code: "dbLogin" });
  });

  test("a second statement waits while one executes", async () => {
    await collect(await run({ sql: "select 1 from dual" }));
    const conn = driver.conns[0]!;
    const release = conn.holdNext();
    const first = collect(await run({ sql: "select a from t" }));
    await Bun.sleep(10);
    expect(await call("data.sql.status", { connection: "c1" })).toMatchObject({ busy: true });
    const second = collect(await run({ sql: "select b from t" }));
    await Bun.sleep(10);
    expect(conn.log.filter((l) => /^select [ab] from t$/.test(l))).toEqual(["select a from t"]);
    release();
    await first;
    await second;
    expect(conn.log.filter((l) => /^select [ab] from t$/.test(l))).toEqual(["select a from t", "select b from t"]);
    expect(await call("data.sql.status", { connection: "c1" })).toMatchObject({ busy: false });
  });

  test("cancel breaks the running statement", async () => {
    await collect(await run({ sql: "select 1 from dual" }));
    const conn = driver.conns[0]!;
    conn.holdNext();
    const p = collect(await run({ sql: "select a from t", runId: "cx" }));
    await Bun.sleep(10);
    expect(await call("data.sql.cancel", { connection: "c1", runId: "cx" })).toEqual({ cancelled: true });
    const lines = await p;
    expect(conn.breaks).toBe(1);
    expect(lines.at(-1)).toMatchObject({ kind: "error", $log: "The statement was cancelled." });
    expect(await call("data.sql.cancel", { connection: "c1", runId: "cx" })).toEqual({ cancelled: false });
  });

  test("aborting the request breaks the statement", async () => {
    await collect(await run({ sql: "select 1 from dual" }));
    const conn = driver.conns[0]!;
    conn.holdNext();
    const ac = new AbortController();
    const p = collect(await run({ sql: "select a from t" }, ac.signal));
    await Bun.sleep(10);
    ac.abort();
    await p;
    expect(conn.breaks).toBe(1);
  });
});

describe("transaction routes", () => {
  test("status, commit, rollback and disconnect", async () => {
    expect(await call("data.sql.status", { connection: "c1" })).toEqual({ connected: false, pending: false, busy: false, pendingAgeMs: null });
    await collect(await run({ sql: "delete from t" }));
    const s: any = await call("data.sql.status", { connection: "c1" });
    expect(s).toMatchObject({ connected: true, pending: true, busy: false });
    expect(s.pendingAgeMs).toBeGreaterThanOrEqual(0);
    expect(await call("data.sql.rollback", { connection: "c1" })).toEqual({ ok: true, log: "Rolled back." });
    expect(await call("data.sql.status", { connection: "c1" })).toMatchObject({ connected: true, pending: false });
    await collect(await run({ sql: "delete from t" }));
    expect(await call("data.sql.commit", { connection: "c1" })).toEqual({ ok: true, log: "Committed." });
    await collect(await run({ sql: "delete from t" }));
    const conn = driver.conns[0]!;
    expect(await call("data.sql.disconnect", { connection: "c1" })).toEqual({ ok: true, log: "disconnected" });
    expect(conn.log.slice(-2)).toEqual(["ROLLBACK", "CLOSE"]);
    expect(await call("data.sql.status", { connection: "c1" })).toMatchObject({ connected: false, pending: false });
    expect(logged.map((l) => l.sql)).toEqual(["delete from t", "ROLLBACK", "delete from t", "COMMIT", "delete from t"]);
  });
});

describe("data.connections.test", () => {
  const test1 = (input: Record<string, unknown>) => call("data.connections.test", input);

  test("never throws: bad url, login failure, success", async () => {
    expect(connectionsTestRoute.id).toBe("data.connections.test");
    expect(await test1({ url: "x", user: "a b" })).toMatchObject({ ok: false, code: "dbBadUser" });
    driver.failConnect = oraError(1017, "invalid username/password");
    expect(await test1({ url: "db/svc", user: "scott", password: "bad" })).toEqual({ ok: false, code: "dbLogin", message: "Login failed: wrong user or password." });
    driver.failConnect = null;
    expect(await test1({ url: "db/svc", user: "scott", password: "pw" })).toEqual({ ok: true });
    expect(driver.open()).toHaveLength(0);
  });

  test("the saved password is used only while url and user match", async () => {
    expect(await test1({ id: "c1", url: "db/dev", user: "scott" })).toEqual({ ok: true });
    expect(driver.creds.at(-1)!.password).toBe("pw");
    expect(await test1({ id: "c1", url: "db/other", user: "scott" })).toEqual({ ok: false, code: "passwordRequired", message: "Enter the password again after changing the URL or user." });
    expect(await test1({ id: "nope", url: "db/dev", user: "scott" })).toMatchObject({ ok: false, code: "dbNotFound" });
  });
});

describe("log masking", () => {
  const cases: [string, string][] = [
    ["create user bob identified by s3cret default tablespace users", "create user bob identified by *** default tablespace users"],
    [`ALTER USER bob IDENTIFIED BY "p@ss word" replace "old pw"`, "ALTER USER bob IDENTIFIED BY *** replace ***"],
    ["create user bob identified by 'it''s'", "create user bob identified by ***"],
    ["create database link l connect to u identified by pw using 'tns'", "create database link l connect to u identified by *** using 'tns'"],
    ["connect scott/tiger@db", "connect scott/***@db"],
    ["select 1 from dual", "select 1 from dual"],
  ];
  for (const [input, expected] of cases) {
    test(input, () => expect(maskSql(input)).toBe(expected));
  }

  test("the ui log row is masked", async () => {
    await collect(await run({ sql: "create user bob identified by s3cret" }));
    expect(logged[0].sql).toBe("create user bob identified by ***");
  });
});
