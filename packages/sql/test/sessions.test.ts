import { beforeEach, describe, expect, test } from "bun:test";
import { AppError } from "@kedalion/contract";
import { mapError } from "../src/errors";
import { altersSession, isWithPlsql, prepareSql, statementKind } from "../src/prepare";
import { READ_ONLY_NOTE, SessionManager, type SessionCreds } from "../src/sessions";
import { createFakeDriver, oraError, type FakeDriver } from "./fake-connection";

let driver: FakeDriver;
let readOnlyAccount: boolean;
let mgr: SessionManager;

const creds = (): SessionCreds => ({ connectString: "db.example:1521/svc", user: "u", password: "s3cret", readOnlyAccount });
const sent = (log: string[]) => log.filter((l) => l !== "PING");
const code = async (p: Promise<unknown>) => ((await p.catch((e) => e)) as AppError).code;

beforeEach(() => {
  driver = createFakeDriver();
  readOnlyAccount = true;
  mgr = new SessionManager({ creds: async () => creds(), connect: driver.connect, totalMs: 5000 });
});

describe("prepare", () => {
  test("trailing slash and semicolon", () => {
    expect(prepareSql("select 1 from dual;\n/")).toBe("select 1 from dual");
    expect(prepareSql("begin null; end;")).toBe("begin null; end;");
    expect(prepareSql("-- only a comment")).toBe("");
  });
  test("classes", () => {
    expect(statementKind("/* c */ SELECT 1 FROM dual")).toBe("query");
    expect(statementKind("insert into t values (1)")).toBe("dml");
    expect(statementKind("create table t (a int)")).toBe("ddl");
    expect(statementKind("commit")).toBe("end");
    expect(statementKind("rollback to sp1")).toBe("other");
    expect(statementKind("begin null; end;")).toBe("other");
  });
  test("with function and session-altering", () => {
    expect(isWithPlsql("with function f return number is begin return 1; end; select f from dual")).toBe(true);
    expect(isWithPlsql("with a as (select 1 x from dual) select * from a")).toBe(false);
    expect(altersSession("alter session set current_schema = x")).toBe(true);
    expect(altersSession("update t set a = 1")).toBe(false);
  });
});

describe("mapError", () => {
  const ctx = { connectString: "db.example:1521/svc", password: "s3cret" };
  test("login, unreachable, other", () => {
    expect(mapError(oraError(1017, "invalid username/password"), ctx).code).toBe("dbLogin");
    const u = mapError(new Error("connect ECONNREFUSED s3cret"), ctx);
    expect(u.code).toBe("dbUnreachable");
    expect(u.message).toBe("The database at db.example can't be reached.");
    expect(String(u.detail)).not.toContain("s3cret");
    expect(mapError(oraError(942, "table or view does not exist\nmore"), ctx).message).toBe("ORA-00942: table or view does not exist");
  });
  test("password scrubbed from message and detail", () => {
    const e = mapError(new Error("ORA-20000: bad s3cret value"), ctx);
    expect(e.message).toBe("ORA-20000: bad *** value");
    expect(String(e.detail)).toBe("ORA-20000: bad *** value");
  });
  test("offset gives a position and a 20 character excerpt", () => {
    const e = mapError(oraError(904, '"NOSUCHCOL": invalid identifier', 7), { ...ctx, sql: "select nosuchcol from dual where 1 = 1" });
    expect(e.message).toBe('ORA-00904: "NOSUCHCOL": invalid identifier at position 7: ...nosuchcol from dual ...');
  });
});

describe("read wrap", () => {
  test("order: read only, query, rollback", async () => {
    const r = await mgr.withRead("c1", "select 1 from dual;");
    expect(r.rows).toEqual([[1]]);
    expect(sent(driver.conns[0]!.log)).toEqual(["SET TRANSACTION READ ONLY", "select 1 from dual", "ROLLBACK"]);
  });

  test("reuses the connection after a ping", async () => {
    await mgr.withRead("c1", "select 1 from dual");
    await mgr.withRead("c1", "select 2 from dual");
    expect(driver.conns).toHaveLength(1);
    expect(driver.conns[0]!.log.filter((l) => l === "PING")).toHaveLength(1);
  });

  test("a dead connection is replaced after a failed ping", async () => {
    await mgr.withRead("c1", "select 1 from dual");
    driver.conns[0]!.dead = true;
    await mgr.withRead("c1", "select 2 from dual");
    expect(driver.conns).toHaveLength(2);
  });

  test("insert and DDL are refused before they are sent", async () => {
    expect(await code(mgr.withRead("c1", "insert into t values (1)"))).toBe("refused");
    expect(await code(mgr.withRead("c1", "drop table t"))).toBe("refused");
    expect(driver.conns).toHaveLength(0);
  });

  test("WITH FUNCTION and WITH PROCEDURE are refused and never sent", async () => {
    expect(await code(mgr.withRead("c1", "with function f return number is begin return 1; end; select f from dual"))).toBe("refused");
    expect(await code(mgr.withRead("c1", "with procedure p is begin null; end; select 1 from dual"))).toBe("refused");
    expect(driver.conns).toHaveLength(0);
  });

  test("SELECT FOR UPDATE is refused by the read-only transaction", async () => {
    expect(await code(mgr.withRead("c1", "select * from t for update"))).toBe("dbError");
    expect(driver.conns[0]!.pending).toBe(false);
  });

  test("a non-builtin function closes and recreates the connection; a builtin does not", async () => {
    await mgr.withRead("c1", "select upper('a'), nvl(null, 1) from dual");
    expect(driver.open()).toHaveLength(1);
    await mgr.withRead("c1", "select pkg.set_state(1) from dual");
    expect(driver.conns[0]!.sessionState).toEqual(["changed"]);
    expect(driver.conns[0]!.closed).toBe(true);
    await mgr.withRead("c1", "select 1 from dual");
    expect(driver.conns).toHaveLength(2);
    expect(driver.open()).toHaveLength(1);
  });

  test("a function can commit on its own and the wrap cannot stop it", async () => {
    await mgr.withRead("c1", "select autonomous_fn(1) from dual");
    expect(driver.conns[0]!.autonomousCommits).toBe(1);
  });

  test("a failed read recreates the connection", async () => {
    await mgr.withRead("c1", "select 1 from dual");
    driver.conns[0]!.failNext = oraError(942, "table or view does not exist");
    expect(await code(mgr.withRead("c1", "select * from nope"))).toBe("dbError");
    expect(driver.conns[0]!.closed).toBe(true);
  });

  test("note line only without readOnlyAccount", async () => {
    expect((await mgr.withRead("c1", "select 1 from dual")).note).toBeNull();
    readOnlyAccount = false;
    expect((await mgr.withRead("c1", "select 1 from dual")).note).toBe(READ_ONLY_NOTE);
    expect(READ_ONLY_NOTE).toBe("note: this connection is not marked read-only.");
  });

  test("two connections; a third call waits", async () => {
    await Promise.all([mgr.withRead("c1", "select 1 from dual"), mgr.withRead("c1", "select 1 from dual")]);
    expect(driver.conns).toHaveLength(2);
    const releases = driver.conns.map((c) => c.holdNext());
    const p1 = mgr.withRead("c1", "select 'a' from dual");
    const p2 = mgr.withRead("c1", "select 'b' from dual");
    await Bun.sleep(20);
    let third = false;
    const p3 = mgr.withRead("c1", "select 'c' from dual").then(() => (third = true));
    await Bun.sleep(20);
    expect(third).toBe(false);
    expect(driver.conns).toHaveLength(2);
    releases.forEach((r) => r());
    await Promise.all([p1, p2, p3]);
    expect(third).toBe(true);
    expect(driver.conns).toHaveLength(2);
  });

  test("total time breaks the call and recreates the connection", async () => {
    await mgr.withRead("c1", "select 1 from dual");
    const conn = driver.conns[0]!;
    conn.holdNext();
    expect(await code(mgr.withRead("c1", "select slow from dual", { totalMs: 20 }))).toBe("timeout");
    expect(conn.breaks).toBe(1);
    expect(conn.closed).toBe(true);
  });

  test("an aborted signal breaks the call", async () => {
    await mgr.withRead("c1", "select 1 from dual");
    const conn = driver.conns[0]!;
    conn.holdNext();
    const ac = new AbortController();
    const p = mgr.withRead("c1", "select slow from dual", { signal: ac.signal });
    await Bun.sleep(10);
    ac.abort();
    expect(await code(p)).toBe("aborted");
    expect(conn.breaks).toBe(1);
  });

  test("a login failure is mapped", async () => {
    driver.failConnect = oraError(1017, "invalid username/password; logon denied");
    expect(await code(mgr.withRead("c1", "select 1 from dual"))).toBe("dbLogin");
  });
});

describe("atomic write", () => {
  beforeEach(() => {
    readOnlyAccount = false;
  });

  test("executes all, then commits", async () => {
    const r = await mgr.write("c1", ["update t set a = 1;", "update t set b = 2"]);
    expect(r).toHaveLength(2);
    expect(sent(driver.conns[0]!.log)).toEqual(["update t set a = 1", "update t set b = 2", "COMMIT"]);
    expect(driver.conns[0]!.closed).toBe(false);
  });

  test("a failure rolls back and recreates", async () => {
    await mgr.write("c1", ["update t set a = 1"]);
    const conn = driver.conns[0]!;
    conn.failNext = oraError(1, "unique constraint violated");
    expect(await code(mgr.write("c1", ["insert into t values (1)", "insert into t values (1)"]))).toBe("dbError");
    expect(conn.log).toContain("ROLLBACK");
    expect(conn.log.filter((l) => l === "COMMIT")).toHaveLength(1);
    expect(conn.closed).toBe(true);
  });

  test("refused on a readOnlyAccount connection", async () => {
    readOnlyAccount = true;
    expect(await code(mgr.write("c1", ["update t set a = 1"]))).toBe("readOnlyAccount");
    expect(driver.conns[0]!.log.filter((l) => l.startsWith("update"))).toHaveLength(0);
  });

  test("a session-altering statement recreates the connection", async () => {
    await mgr.write("c1", ["alter session set current_schema = x"]);
    expect(driver.conns[0]!.closed).toBe(true);
    await mgr.write("c1", ["update t set a = 1"]);
    expect(driver.conns[1]!.closed).toBe(false);
  });
});

describe("explain", () => {
  test("runs on a throwaway connection that is rolled back and closed", async () => {
    await mgr.ui.run("c1", "update t set a = 1");
    await mgr.explain("c1", "select * from t");
    const ui = driver.conns[0]!;
    const tmp = driver.conns[1]!;
    expect(tmp.log.at(-2)).toBe("ROLLBACK");
    expect(tmp.closed).toBe(true);
    expect(ui.log.filter((l) => l === "COMMIT" || l === "ROLLBACK")).toHaveLength(0);
    expect(mgr.ui.status("c1").pending).toBe(true);
  });
});

describe("ui session", () => {
  beforeEach(() => {
    readOnlyAccount = false;
  });

  test("DML sets pending with an age, commit clears it", async () => {
    let now = 1000;
    mgr = new SessionManager({ creds: async () => creds(), connect: driver.connect, now: () => now });
    expect(mgr.ui.status("c1")).toEqual({ connected: false, pending: false, busy: false, since: null });
    await mgr.ui.run("c1", "insert into t values (1)");
    now = 5000;
    await mgr.ui.run("c1", "update t set a = 2");
    expect(mgr.ui.status("c1")).toEqual({ connected: true, pending: true, busy: false, since: 1000 });
    expect(mgr.pending()).toEqual([{ connectionId: "c1", since: 1000 }]);
    await mgr.ui.commit("c1");
    expect(mgr.ui.status("c1").pending).toBe(false);
    expect(driver.conns[0]!.log).toContain("COMMIT");
  });

  test("rollback clears pending", async () => {
    await mgr.ui.run("c1", "delete from t");
    await mgr.ui.rollback("c1");
    expect(mgr.ui.status("c1").pending).toBe(false);
    expect(driver.conns[0]!.log).toContain("ROLLBACK");
  });

  test("DDL clears pending; a query leaves it", async () => {
    await mgr.ui.run("c1", "insert into t values (1)");
    await mgr.ui.run("c1", "select * from t");
    expect(mgr.ui.status("c1").pending).toBe(true);
    await mgr.ui.run("c1", "create table x (a int)");
    expect(mgr.ui.status("c1").pending).toBe(false);
  });

  test("empty statement is not sent", async () => {
    expect((await mgr.ui.run("c1", "-- nothing")).kind).toBe("empty");
    expect(driver.conns).toHaveLength(0);
  });

  test("statements wait for each other", async () => {
    await mgr.ui.run("c1", "select 1 from dual");
    const conn = driver.conns[0]!;
    const release = conn.holdNext();
    const first = mgr.ui.run("c1", "select 'a' from dual");
    const second = mgr.ui.run("c1", "select 'b' from dual");
    await Bun.sleep(20);
    expect(conn.log.filter((l) => l.startsWith("select '"))).toEqual(["select 'a' from dual"]);
    release();
    await Promise.all([first, second]);
    expect(conn.log.filter((l) => l.startsWith("select '"))).toHaveLength(2);
  });

  test("an open stream holds the session until closed", async () => {
    const s = await mgr.ui.stream("c1", "select * from t");
    let ran = false;
    const p = mgr.ui.run("c1", "select 1 from dual").then(() => (ran = true));
    await Bun.sleep(20);
    expect(ran).toBe(false);
    const rows: unknown[] = [];
    for await (const r of s.rows) rows.push(r);
    await p;
    expect(rows).toEqual([[1]]);
    expect(ran).toBe(true);
  });

  test("a lost connection with pending changes is reported, then reconnects", async () => {
    await mgr.ui.run("c1", "insert into t values (1)");
    driver.conns[0]!.dead = true;
    expect(await code(mgr.ui.run("c1", "select 1 from dual"))).toBe("dbSessionLost");
    expect(mgr.ui.status("c1").pending).toBe(false);
    await mgr.ui.run("c1", "select 1 from dual");
    expect(driver.conns).toHaveLength(2);
  });

  test("close rolls back", async () => {
    await mgr.ui.run("c1", "insert into t values (1)");
    const conn = driver.conns[0]!;
    await mgr.ui.disconnect("c1");
    expect(conn.log.slice(-2)).toEqual(["ROLLBACK", "CLOSE"]);
    expect(conn.pending).toBe(false);
    expect(mgr.ui.status("c1").connected).toBe(false);
  });

  test("closeIdle keeps a ui session with pending changes", async () => {
    await mgr.ui.run("c1", "insert into t values (1)");
    await mgr.closeIdle("c1");
    expect(driver.conns[0]!.closed).toBe(false);
    await mgr.ui.commit("c1");
    await mgr.closeIdle("c1");
    expect(driver.conns[0]!.closed).toBe(true);
  });

  test("a driver error is mapped and the password scrubbed", async () => {
    await mgr.ui.run("c1", "select 1 from dual");
    driver.conns[0]!.failNext = new Error("ORA-20001: s3cret leaked");
    const e = (await mgr.ui.run("c1", "select 2 from dual").catch((x) => x)) as AppError;
    expect(e.code).toBe("dbError");
    expect(e.message).toBe("ORA-20001: *** leaked");
  });
});
