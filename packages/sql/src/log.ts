import type { DataStore, SqlLogRow } from "@kedalion/contract/data-store";
import { maskSql } from "@kedalion/lex";
import { statementKind } from "./prepare";

/** True for any statement that is not a query. */
export function isWrite(sql: string): boolean {
  return statementKind(sql) !== "query";
}

/** Appends a masked row to `sql_log`; never throws (a failing log must not fail the statement). */
export function appendSqlLog(store: Pick<DataStore, "sqlLog">, row: SqlLogRow, warn?: (message: string) => void): void {
  try {
    store.sqlLog.append({ ...row, sql: maskSql(row.sql) });
  } catch (e) {
    warn?.(`sql_log append failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}
