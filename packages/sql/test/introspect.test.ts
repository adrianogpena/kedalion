import { describe, expect, test } from "bun:test";
import type { Connect } from "../src/driver";
import { clearSchemaCache, MAX_COLUMNS, MAX_OWNERS, querySchema } from "../src/introspect";
import { SessionManager } from "../src/sessions";
import { createFakeDriver } from "./fake-connection";

const manager = (respond: (sql: string) => unknown[][] | undefined) => {
  const driver = createFakeDriver();
  driver.respond = respond;
  const connect: Connect = async (creds) => {
    const c = await driver.connect(creds);
    const execute = c.execute.bind(c);
    c.execute = async (sql, binds, o) => {
      const r = await execute(sql, binds, o);
      const cut = o?.maxRows !== undefined && r.rows.length > o.maxRows;
      return cut ? { ...r, rows: r.rows.slice(0, o!.maxRows), truncated: true } : r;
    };
    return c;
  };
  return new SessionManager({ creds: async () => ({ url: "db", user: "scott", password: "pw" }) as never, connect });
};

const base = (sql: string): unknown[][] | undefined => {
  if (/sys_context/.test(sql)) return [["SCOTT"]];
  if (/^select count/.test(sql)) return [[1, 1]];
  if (/^select object_name, object_type/.test(sql)) return [["A", "TABLE"]];
  return undefined;
};

describe("introspection caps", () => {
  test("the caps are 200,000 columns and 5,000 owners", () => {
    expect(MAX_COLUMNS).toBe(200_000);
    expect(MAX_OWNERS).toBe(5_000);
  });

  test("5,000 owners are not truncated, 5,001 are", async () => {
    for (const [count, truncated] of [[MAX_OWNERS, false], [MAX_OWNERS + 1, true]] as const) {
      clearSchemaCache();
      const s = manager((sql) => (/^select username/.test(sql) ? Array.from({ length: count }, (_, i) => [`U${i}`]) : base(sql)));
      const r = await querySchema(s, "c1", { columns: false, limit: 10 });
      expect(r.truncated).toBe(truncated);
      expect(r.moreOwners).toBe(true);
    }
  });

  test("200,000 columns are not truncated, 200,001 are", async () => {
    for (const [count, truncated] of [[MAX_COLUMNS, false], [MAX_COLUMNS + 1, true]] as const) {
      clearSchemaCache();
      const s = manager((sql) => (/^select table_name, column_name/.test(sql) ? Array.from({ length: count }, (_, i) => ["A", `C${i}`, "NUMBER", "Y"]) : /^select username/.test(sql) ? [["SCOTT"]] : base(sql)));
      const r = await querySchema(s, "c1", { columns: true, limit: 10 });
      expect(r.truncated).toBe(truncated);
      expect(r.tables[0]!.columns).toHaveLength(MAX_COLUMNS);
    }
  });
});
