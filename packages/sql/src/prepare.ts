import { firstKeyword, nonBuiltinCalls, tokenize, type Token } from "@kedalion/lex";

export type StatementKind = "query" | "dml" | "ddl" | "end" | "other";

const PLSQL = /^(?:BEGIN|DECLARE|CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:NON)?EDITIONABLE\s+)?(?:PROCEDURE|FUNCTION|PACKAGE|TRIGGER|TYPE)\b)/i;
const DDL = new Set(["create", "alter", "drop", "truncate", "grant", "revoke", "rename", "comment", "audit", "noaudit", "purge", "flashback", "analyze"]);
const SESSION_ALTERING = /^(?:ALTER\s+SESSION|SET\s+ROLE|SET\s+CURRENT_SCHEMA)\b/i;

const isBlank = (t: Token) => t.kind === "whitespace" || t.kind === "comment";

/** The statement without leading whitespace and comments. */
function head(sql: string): string {
  const first = tokenize(sql).find((t) => !isBlank(t));
  return first ? sql.slice(first.start) : "";
}

/**
 * The statement as Oracle takes it: without a trailing `/` line and, unless it is PL/SQL, without one trailing `;`.
 * Empty when nothing is left (only comments).
 */
export function prepareSql(sql: string): string {
  let s = sql.trim().replace(/(?:^|\n)[ \t]*\/[ \t]*$/, "").trimEnd();
  if (!PLSQL.test(head(s)) && s.endsWith(";")) s = s.slice(0, -1).trimEnd();
  return head(s) ? s : "";
}

/** `ddl` and COMMIT/ROLLBACK end the transaction; `dml`, PL/SQL and unknown statements may leave changes pending. */
export function statementKind(sql: string): StatementKind {
  const word = firstKeyword(tokenize(sql)) ?? "";
  if (word === "select" || word === "with") return "query";
  if (["insert", "update", "delete", "merge"].includes(word)) return "dml";
  if (DDL.has(word)) return "ddl";
  if (word === "commit" || (word === "rollback" && !/^ROLLBACK\s+(?:WORK\s+)?TO\b/i.test(head(sql)))) return "end";
  return "other";
}

/** `WITH FUNCTION ...` and `WITH PROCEDURE ...` declare PL/SQL inline: refused on the read path. */
export function isWithPlsql(sql: string): boolean {
  const words = tokenize(sql).filter((t) => !isBlank(t));
  return words[0]?.text.toLowerCase() === "with" && ["function", "procedure"].includes(words[1]?.text.toLowerCase() ?? "");
}

/** True when the statement changes session state (`ALTER SESSION`, `SET ROLE`, `SET CURRENT_SCHEMA`) or is PL/SQL that may. */
export function altersSession(sql: string): boolean {
  const h = head(sql);
  return SESSION_ALTERING.test(h) || /^(?:BEGIN|DECLARE)\b/i.test(h) || PLSQL.test(h);
}

/** True when a SELECT calls a function that is not an Oracle built-in (it may change session or package state). */
export function callsUserCode(sql: string): boolean {
  return nonBuiltinCalls(tokenize(sql)).length > 0;
}
