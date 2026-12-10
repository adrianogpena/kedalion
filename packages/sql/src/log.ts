import type { DataStore, SqlLogRow } from "@kedalion/contract/data-store";
import { statementKind } from "./prepare";

const VALUE = String.raw`"[^"]*"|'(?:[^']|'')*'|[^\s;,)'"]+`;
const IDENTIFIED = new RegExp(String.raw`(\bidentified\s+by\s+(?:values\s+)?)(?:${VALUE})`, "gi");
const REPLACE = new RegExp(String.raw`(\breplace\s+)(?:${VALUE})`, "gi");
const CONNECT = new RegExp(String.raw`(\b(?:connect|conn)\s+[^\s/@]+/)(?:"[^"]*"|[^\s@]*)`, "gi");

/** The statement with passwords replaced by `***`: `identified by`, the old password of `alter user`, `connect user/password`. */
export function maskSql(sql: string): string {
  let out = sql.replace(IDENTIFIED, "$1***").replace(CONNECT, "$1***");
  if (/^\s*alter\s+user\b/i.test(out)) out = out.replace(REPLACE, "$1***");
  return out;
}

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
