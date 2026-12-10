import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DataConnection } from "@kedalion/contract/data-store";
import { createToolHarness } from "@kedalion/mcp/testing";
import { destructiveStatements } from "../src/destructive";
import { clearSchemaCache } from "../src/introspect";
import { sqlSessions } from "../src/host";
import { sqlModule } from "../src/module";
import { SessionManager, storeCreds } from "../src/sessions";
import { closest, tablesIn } from "../src/suggest";
import { setConfirmWait } from "../src/tools";
import { createFakeDriver, oraError, type FakeDriver } from "./fake-connection";

const conn = (id: string, name: string, readOnlyAccount: boolean): DataConnection => ({ id, name, url: `db/${name}`, user: "scott", readOnlyAccount, password: null });
const DEV = conn("c1", "Dev", false);
const RO = conn("c2", "Ro", true);

let saved: DataConnection[];
let logged: unknown[];
let driver: FakeDriver;
const h = createToolHarness([sqlModule]);
const store = {
  connections: {
    get: (id: string) => saved.find((c) => c.id === id),
    getByName: (n: string) => saved.find((c) => c.name.toLowerCase() === n.toLowerCase()),
    list: () => saved,
    resolvePassword: async () => "pw",
  },
  defaults: { forProject: () => undefined },
  sqlLog: { append: (row: unknown) => logged.push(row) },
};
(h.mctx.ctx.stores as unknown as { data: unknown }).data = store;

const text = (r: Awaited<ReturnType<typeof h.call>>) => h.text(r);
const stmts = () => driver.conns.flatMap((c) => c.log);

beforeEach(() => {
  saved = [DEV, RO];
  logged = [];
  driver = createFakeDriver();
  clearSchemaCache();
  setConfirmWait(30_000);
  sqlSessions.set(new SessionManager({ creds: storeCreds(store as never, (u) => u), connect: driver.connect }));
});

describe("sql_run", () => {
  test("a select returns the tab table, notes more rows and the read-only note", async () => {
    driver.respond = (sql) => (sql.startsWith("select a") ? [[1, "x"], [2, "y"], [3, "z"]] : undefined);
    const r = await h.call("sql_run", { connection: "dev", sql: "select a, b from t;", maxRows: 2 });
    expect(r.isError).toBeUndefined();
    expect(text(r)).toMatch(/^\[Dev\] 2 rows, \d+ ms, more rows exist \(maxRows=2; narrow the query or raise maxRows up to 1000\)\nC\n1\tx\n2\ty\nnote: this connection is not marked read-only\.$/);
    expect(logged).toHaveLength(1);
  });

  test("the account marked read-only gets no note and cells are folded and cut", async () => {
    driver.respond = () => [["a\tb\nc", null, "x".repeat(30)]];
    const r = await h.call("sql_run", { connection: "Ro", sql: "select 1 from dual", maxCell: 20 });
    expect(text(r)).toMatch(/^\[Ro\] 1 row, \d+ ms\nC\na b c\tNULL\tx{20}…\(\+10\)$/);
  });

  test("a missing connection is never assumed, even with one saved", async () => {
    saved = [DEV];
    const r = await h.call("sql_run", { sql: "select 1 from dual" });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe("no_connection: No connection given. Ask the user which connection to use; do not choose one. Saved: Dev");
    expect(driver.conns).toHaveLength(0);
    saved = [];
    expect(text(await h.call("sql_run", { connection: "x", sql: "select 1 from dual" }))).toBe("no_connection: No saved connections. The user adds one in Settings > Data.");
  });

  test("an unknown connection lists the saved ones", async () => {
    expect(text(await h.call("sql_run", { connection: "nope", sql: "select 1 from dual" }))).toBe('unknown_connection: Unknown connection "nope". Saved: Dev, Ro');
  });

  test("allowWrite and commit name sql_write; non-reads are refused", async () => {
    expect(text(await h.call("sql_run", { connection: "Dev", sql: "select 1 from dual", allowWrite: true }))).toBe("invalid_args: sql_run is read-only. Use sql_write for changes.");
    expect(text(await h.call("sql_run", { connection: "Dev", sql: "select 1 from dual", commit: true }))).toContain("sql_write");
    expect(text(await h.call("sql_run", { connection: "Dev", sql: "delete from t" }))).toBe("refused: Refused: DELETE is not a read. Use sql_write for changes.");
    expect(text(await h.call("sql_run", { connection: "Dev", sql: "with function f return number is begin return 1; end; select f from dual" }))).toBe("refused: Refused: inline PL/SQL. Use sql_write for changes.");
    expect(text(await h.call("sql_run", { connection: "Dev", sql: " ; " }))).toBe("empty_statement: Empty statement.");
    expect(driver.conns).toHaveLength(0);
  });

  test("saveTo needs an absolute new path, writes the whole result and lifts the cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kd-sql-"));
    driver.respond = () => [[1], [2], [3], [4], [5]];
    expect(text(await h.call("sql_run", { connection: "Dev", sql: "select 1 from dual", saveTo: "rel.tsv" }))).toBe("invalid_args: Pass an absolute path, not rel.tsv");
    const file = join(dir, "sub", "out.tsv");
    const r = await h.call("sql_run", { connection: "Dev", sql: "select 1 from dual", saveTo: file, maxRows: 4 });
    expect(text(r)).toMatch(/^\[Dev\] 4 rows saved to .+out\.tsv \(\d+ chars, \d+ ms\), more rows exist \(maxRows=4; narrow the query or raise maxRows up to 100000\)\nC\n1\n2\n3\nnote:/);
    expect(readFileSync(file, "utf8")).toBe("C\n1\n2\n3\n4\n");
    expect(existsSync(`${file}.kd-tmp`)).toBe(false);
    expect(text(await h.call("sql_run", { connection: "Dev", sql: "select 1 from dual", saveTo: file }))).toBe(`invalid_args: ${file} already exists; pass a new path`);
    writeFileSync(join(dir, "old.tsv"), "keep");
    await h.call("sql_run", { connection: "Dev", sql: "select 1 from dual", saveTo: join(dir, "old.tsv") });
    expect(readFileSync(join(dir, "old.tsv"), "utf8")).toBe("keep");
  });

  test("Did you mean lists at most 5 names and is omitted when the lookup fails", async () => {
    const names = ["ORD1", "ORD2", "ORD3", "ORD4", "ORD5", "ORD6", "ORD7", "CUSTOMERS"];
    let lookup = true;
    driver.respond = (sql) => {
      if (/from ord\b/i.test(sql)) throw oraError(942, "table or view does not exist");
      if (/from all_objects/.test(sql)) {
        if (!lookup) throw oraError(1031, "insufficient privileges");
        return names.map((n) => [n]);
      }
      return undefined;
    };
    const first = text(await h.call("sql_run", { connection: "Dev", sql: "select * from ord" }));
    expect(first).toBe("sql_error: ORA-00942: table or view does not exist\nDid you mean: ORD1, ORD2, ORD3, ORD4, ORD5?");
    lookup = false;
    expect(text(await h.call("sql_run", { connection: "Dev", sql: "select * from ord" }))).toBe("sql_error: ORA-00942: table or view does not exist");
  });
});

describe("sql_write", () => {
  test("statements commit together and report the rows", async () => {
    const r = await h.call("sql_write", { connection: "Dev", statements: ["update t set a = 1 where id = 1", "insert into t values (2)"], expectRows: 2 });
    expect(text(r)).toMatch(/^\[Dev\] committed: 2 rows affected, \d+ ms\.$/);
    expect(stmts()).toContain("COMMIT");
    expect((logged[0] as { write: boolean }).write).toBe(true);
  });

  test("an expectRows mismatch rolls back and commits nothing", async () => {
    const r = await h.call("sql_write", { connection: "Dev", statements: ["update t set a = 1 where id = 1", "insert into t values (2)"], expectRows: 5 });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe("sql_rows_mismatch: 2 rows affected, expected 5; rolled back, nothing changed.");
    const c = driver.conns[0]!;
    expect(c.log).not.toContain("COMMIT");
    expect(c.log).toContain("ROLLBACK");
    expect(c.pending).toBe(false);
  });

  test("argument rules", async () => {
    expect(text(await h.call("sql_write", { connection: "Dev" }))).toBe("invalid_args: Pass sql or statements, not both.");
    expect(text(await h.call("sql_write", { connection: "Dev", sql: "update t set a = 1 where b = 1", statements: ["x"] }))).toBe("invalid_args: Pass sql or statements, not both.");
    expect(text(await h.call("sql_write", { connection: "Dev", statements: [] }))).toBe("empty_statement: Empty statement.");
    expect(text(await h.call("sql_write", { connection: "Dev", sql: "create table t (a int)", expectRows: 0 }))).toBe("invalid_args: expectRows applies to DML only.");
    expect(text(await h.call("sql_write", { connection: "Ro", sql: "update t set a = 1 where b = 1" }))).toBe("read_only_account: Ro is marked read-only; sql_write refused.");
    expect(driver.conns).toHaveLength(0);
  });

  test("a failure rolls back and DDL says it auto-commits", async () => {
    const upd = "update t set a = 1 where b = 1";
    const ddl = await h.call("sql_write", { connection: "Dev", sql: "create table t2 (a int)" });
    expect(text(ddl)).toMatch(/^\[Dev\] done, \d+ ms\. DDL auto-committed by Oracle; rollback is not possible\.$/);
    driver.conns[0]!.failNext = oraError(1, "unique constraint violated");
    const r = await h.call("sql_write", { connection: "Dev", sql: upd });
    expect(text(r)).toBe("sql_rolled_back: ORA-00001: unique constraint violated; rolled back, nothing changed.");
  });
});

describe("destructive confirm", () => {
  const ask = (answer: (o: { signal: AbortSignal }) => Promise<{ ok: boolean; reason?: string }>) => {
    (h.mctx as unknown as { confirm: unknown }).confirm = { ask: (_q: unknown, o: { signal: AbortSignal }) => answer(o) };
  };

  test("a declined, unanswered or window-less question runs nothing", async () => {
    ask(async () => ({ ok: false }));
    expect(text(await h.call("sql_write", { connection: "Dev", sql: "delete from t" }))).toBe("refused_by_user: The user declined the statement; nothing was run.");
    ask(async () => ({ ok: false, reason: "noWindow" }));
    expect(text(await h.call("sql_write", { connection: "Dev", sql: "drop table t" }))).toBe("refused_by_user: No window to confirm; nothing was run.");
    setConfirmWait(10);
    ask((o) => new Promise((res) => o.signal.addEventListener("abort", () => res({ ok: false }))));
    expect(text(await h.call("sql_write", { connection: "Dev", sql: "update t set a = 1" }))).toBe("refused_by_user: No answer in time; nothing was run.");
    expect(driver.conns).toHaveLength(0);
  });

  test("a confirmed statement runs; a safe one never asks", async () => {
    ask(async () => ({ ok: true }));
    expect(text(await h.call("sql_write", { connection: "Dev", sql: "delete from t" }))).toContain("committed: 1 rows");
    ask(async () => {
      throw new Error("must not ask");
    });
    expect(text(await h.call("sql_write", { connection: "Dev", sql: "delete from t where id = 1" }))).toContain("committed");
  });

  test("the lex rule", () => {
    expect(destructiveStatements("DROP TABLE t")).toHaveLength(1);
    expect(destructiveStatements("delete from t where id in (select 1 from dual)")).toHaveLength(0);
    expect(destructiveStatements("delete from t where (a = 1)")).toHaveLength(0);
    expect(destructiveStatements("update t set a = (select 1 from x where y = 1)")).toHaveLength(1);
    expect(destructiveStatements("update t set a = 'where'")).toHaveLength(1);
    expect(destructiveStatements("alter table t drop column c")).toHaveLength(1);
    expect(destructiveStatements("alter table t add c int")).toHaveLength(0);
    expect(destructiveStatements("insert into t values (1)")).toHaveLength(0);
    expect(destructiveStatements("select * from t for update")).toHaveLength(0);
    expect(destructiveStatements("begin delete from t; commit; end;")).toEqual(["delete from t"]);
    expect(destructiveStatements("begin if x then update t set a = 1 where b = 2; end if; end;")).toHaveLength(0);
    expect(destructiveStatements("begin execute immediate 'drop table t'; end;")).toHaveLength(1);
  });
});

const dict = (sql: string): unknown[][] | undefined => {
  if (/sys_context/.test(sql)) return [["SCOTT"]];
  if (/^select count/.test(sql)) return [[3, 2]];
  if (/^select username/.test(sql)) return [["HR"], ["SCOTT"], ["SYS"]];
  if (/^select object_name, object_type/.test(sql)) return [["A", "TABLE"], ["B", "VIEW"]];
  if (/^select table_name, column_name/.test(sql)) return [["A", "ID", "NUMBER", "N"], ["A", "NAME", "VARCHAR2", "Y"], ["B", "X", "DATE", "Y"]];
  return undefined;
};

describe("sql_schema", () => {
  test("layout, owners, filter pushed into the query, and the 60 s cache", async () => {
    driver.respond = dict;
    const r = await h.call("sql_schema", { connection: "Dev" });
    expect(text(r)).toBe("[Dev] owner SCOTT: 2 of 3 tables; other owners: HR, SYS\nA (ID NUMBER!, NAME VARCHAR2)\nB [view] (X DATE)");
    const before = stmts().length;
    expect(text(await h.call("sql_schema", { connection: "Dev", columns: false, limit: 1 }))).toBe("[Dev] owner SCOTT: 2 of 3 tables; showing 1, narrow with filter or raise limit; other owners: HR, SYS\nA");
    expect(stmts().length).toBe(before);
    const f = await h.call("sql_schema", { connection: "Dev", owner: "scott", filter: "ord*, cust", columns: false });
    expect(text(f).split("\n")[0]).toBe("[Dev] owner SCOTT: 2 of 3 tables");
    const q = stmts().filter((s) => s.startsWith("select object_name, object_type")).pop()!;
    expect(q).toContain("upper(object_name) like 'ORD%' escape");
    expect(q).toContain("like '%CUST%'");
    expect(q).toContain("owner = 'SCOTT'");
  });
});

describe("sql_table", () => {
  const respond = (sql: string): unknown[][] | undefined => {
    if (/sys_context/.test(sql)) return [["SCOTT"]];
    if (/^select object_type/.test(sql)) return /object_name = 'T1'/.test(sql) ? [["TABLE"]] : [];
    if (/^select object_name from/.test(sql)) return [["T1"], ["GONE2"]];
    if (/from all_indexes/.test(sql)) return [["IX1", "UNIQUE", "A"], ["IX1", "UNIQUE", "B"]];
    if (/from all_constraints c where/.test(sql) && /select c.constraint_name/.test(sql)) return [["PK1", "P", "GENERATED NAME", null, null, null, null]];
    if (/from all_cons_columns where/.test(sql)) return [["PK1", "A"]];
    if (/dbms_metadata/.test(sql)) return [["CREATE TABLE T1 (A INT)"]];
    return [];
  };

  test("several names: a missing one does not hide the others", async () => {
    driver.respond = respond;
    const r = await h.call("sql_table", { connection: "Dev", name: "t1, gone" });
    expect(text(r)).toBe(
      "[Dev] SCOTT.T1\nindexes: IX1 unique(A, B)\nconstraints:\n  P PK1 (A)\nddl:\nCREATE TABLE T1 (A INT)\n\ntable_not_found: Table SCOTT.GONE not found. Did you mean: GONE2?",
    );
    const all = await h.call("sql_table", { connection: "Dev", name: "gone", ddl: false });
    expect(all.isError).toBe(true);
    expect(text(all)).toBe("table_not_found: Table SCOTT.GONE not found. Did you mean: GONE2?");
    expect(text(await h.call("sql_table", { connection: "Dev", name: "a,b,c,d,e,f,g,h,i,j,k" }))).toBe("invalid_args: Pass at most 10 names.");
  });
});

describe("sql_explain", () => {
  test("prints the plan tree from a throwaway connection", async () => {
    driver.respond = (sql) =>
      /from plan_table/i.test(sql)
        ? [[0, null, 0, "SELECT STATEMENT", null, null, null, 5, 10, null, null], [1, 0, 1, "TABLE ACCESS", "FULL", "SCOTT", "T", 5, 10, null, "A=1"]]
        : undefined;
    const r = await h.call("sql_explain", { connection: "Dev", sql: "select * from t where a = 1" });
    expect(text(r)).toBe("[Dev] plan\nSELECT STATEMENT  (cost=5; rows=10)\n  TABLE ACCESS FULL SCOTT.T  (cost=5; rows=10; filter: A=1)");
    expect(driver.conns[0]!.closed).toBe(true);
  });
});

describe("suggestions", () => {
  test("closest ranks case, substring, then edit distance and caps at 5", () => {
    expect(closest("orders", ["ORDERS", "MY_ORDERS", "ORDRS", "ZZZ"])).toEqual(["ORDERS", "MY_ORDERS", "ORDRS"]);
    expect(closest("x", [])).toEqual([]);
    expect(closest("ord", ["a_ord", "b_ord", "c_ord", "d_ord", "e_ord", "f_ord"])).toHaveLength(5);
  });
  test("tables of a statement", () => {
    expect(tablesIn("select * from a x, scott.b join c on 1 = 1 where d in (select 1 from e)")).toEqual([{ name: "A" }, { owner: "SCOTT", name: "B" }, { name: "C" }, { name: "E" }]);
  });
});
