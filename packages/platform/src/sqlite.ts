import { Database } from "bun:sqlite";
import type { Db } from "@kedalion/core/ports";

type Bindings = import("bun:sqlite").SQLQueryBindings[];

function adapt(db: Database): Db {
  return {
    exec: (sql) => void db.exec(sql),
    run(sql, params = []) {
      const r = db.query(sql).run(...(params as Bindings));
      return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
    },
    get: <T>(sql: string, params: unknown[] = []) => (db.query(sql).get(...(params as Bindings)) ?? undefined) as T | undefined,
    all: <T>(sql: string, params: unknown[] = []) => db.query(sql).all(...(params as Bindings)) as T[],
    transaction: <T>(fn: () => T) => db.transaction(fn)(),
    close: () => db.close(),
  };
}

/** Opens (creating) a database: WAL, `busy_timeout` 5000, `foreign_keys` on. */
export function openDb(file: string): Db {
  const db = new Database(file, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  return adapt(db);
}

/** Read-only open: no WAL pragma, integers beyond 2^53 come back as bigint. */
export function openReadOnly(file: string): Db {
  const db = new Database(file, { readonly: true, safeIntegers: true });
  return adapt(db);
}
