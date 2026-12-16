import { AppError, tool } from "@kedalion/contract";
import type { DataConnection, DataStore } from "@kedalion/contract/data-store";
import type { ToolCtx } from "@kedalion/mcp";
import { z } from "zod";
import { destructiveStatements } from "@kedalion/lex";
import { checkSaveTo, clamp, jsonRows, planText, saveFile, tsv, tsvRow, writeReason } from "./format";
import { sqlSessions } from "./host";
import { appendSqlLog } from "./log";
import { clearSchemaCache, currentOwner, MAX_TABLE_NAMES, queryExplain, querySchema, queryTable, splitName, tableNames, type TableDetails } from "./introspect";
import { prepareSql, statementKind } from "./prepare";
import type { SessionManager } from "./sessions";
import { closest, suggestForError } from "./suggest";

const invalid = (message: string) => new AppError("invalid", "invalid_args", message);

const CONNECTION_TEXT = "Connection name or id from data_sources. Use the one the user named or the session context names. Omitted: the connection the user marked as default in Settings > Data, for reads; if there is none, ask the user, never choose.";
const connectionArg = z.string().optional().describe(CONNECTION_TEXT);

let confirmWaitMs = 30_000;
/** Test seam: how long a destructive confirm waits (the client gives up a silent call at 60 s; the wait is that minus 30 s). */
export function setConfirmWait(ms: number): void {
  confirmWaitMs = ms;
}

interface Picked {
  conn: DataConnection;
  store: DataStore;
  sessions: SessionManager;
}

function pick(ctx: ToolCtx, ref: string | undefined, write = false): Picked {
  const store = ctx.mctx.ctx.stores.data;
  if (!store) throw new AppError("internal", "not_ready", "The data module is not ready.");
  const all = store.connections.list();
  if (all.length === 0) throw new AppError("invalid", "no_connection", "No saved connections. The user adds one in Settings > Data.");
  const saved = all.map((c) => c.name).join(", ");
  const wanted = ref?.trim() ?? "";
  let conn: DataConnection | undefined;
  if (!wanted) {
    const d = ctx.caller.projectId ? store.defaults.forProject(ctx.caller.projectId) : undefined;
    const projectDefault = d?.connectionId ? store.connections.get(d.connectionId) : undefined;
    const fallback = projectDefault ?? store.connections.getDefault?.();
    if (fallback && !write) return { conn: fallback, store, sessions: sqlSessions.get() };
    const why = fallback ? ` The default connection ${fallback.name} is used for reads only; a write needs the connection the user named.` : "";
    throw new AppError("invalid", "no_connection", `No connection given. Ask the user which connection to use; do not choose one.${why} Saved: ${saved}`);
  }
  conn = store.connections.get(wanted) ?? store.connections.getByName(wanted);
  if (!conn) throw new AppError("notfound", "unknown_connection", `Unknown connection "${wanted}". Saved: ${saved}`);
  return { conn, store, sessions: sqlSessions.get() };
}

const WRAPPED = new Set(["sql_error", "timeout", "aborted", "dbUnreachable", "dbLogin", "dbSessionLost"]);

function fail(e: unknown, conn: DataConnection): unknown {
  if (!(e instanceof AppError)) return e;
  switch (e.code) {
    case "dbNotFound":
      return new AppError("notfound", "connection_gone", `Connection "${conn.name}" no longer exists.`);
    case "empty":
      return new AppError("invalid", "empty_statement", "Empty statement.");
    case "refused":
      return new AppError("invalid", "refused", `Refused: ${e.message} Use sql_write for changes.`);
    case "dbError":
      return new AppError("internal", "sql_error", e.message, e.detail);
    case "readOnlyAccount":
      return new AppError("forbidden", "read_only_account", `${conn.name} is marked read-only; sql_write refused.`);
    case "timeout":
    case "aborted":
      return new AppError("internal", e.code, e.message);
  }
  return e;
}

async function withHints(e: unknown, p: Picked, sql: string, signal: AbortSignal): Promise<unknown> {
  const err = fail(e, p.conn);
  if (!(err instanceof AppError) || err.code !== "sql_error") return err;
  const hits = await suggestForError(p.sessions, p.conn.id, sql, err.message, signal);
  return hits.length ? new AppError(err.kind, err.code, `${err.message}\nDid you mean: ${hits.join(", ")}?`, err.detail) : err;
}

function record(ctx: ToolCtx, p: Picked, sql: string, write: boolean, started: number, rows: number | null, error: string | null): void {
  appendSqlLog(
    p.store,
    { source: "mcp", caller: ctx.caller.launchId ?? "anonymous", write, connectionId: p.conn.id, sql, at: started, ms: Date.now() - started, rows, error },
    (m) => ctx.log.warn(m),
  );
}

const plural = (n: number) => `${n} row${n === 1 ? "" : "s"}`;

// ---- sql_run ----

const runInput = z.object({
  connection: connectionArg,
  sql: z.string().describe("One SELECT or WITH statement, no trailing semicolon."),
  maxRows: z.number().optional().describe("Most rows returned (default 50, max 1000; up to 100000 with saveTo)."),
  maxCell: z.number().optional().describe("Most characters per cell (default 200, 20-5000)."),
  format: z.enum(["tsv", "json"]).optional().describe("tsv (default, cheapest) or json (array of objects)."),
  timeoutMs: z.number().optional().describe("Cancel after this long (default 60000, 1000-600000)."),
  saveTo: z.string().optional().describe("Absolute path of a new file to save the whole result to."),
  allowWrite: z.boolean().optional().describe("Not supported: use sql_write."),
  commit: z.boolean().optional().describe("Not supported: use sql_write."),
});

const run = tool<ToolCtx, typeof runInput>({
  name: "sql_run",
  title: "Run SQL (read-only)",
  description:
    "Run one read-only SQL statement (SELECT or WITH) on a saved Oracle connection; rows come as a tab-separated table with the header first, plus row count and time. Reports when more rows exist. One statement per call. To insert, update or delete use sql_write.",
  input: runInput,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  async handler(ctx, a) {
    if (a.allowWrite !== undefined || a.commit !== undefined) throw invalid("sql_run is read-only. Use sql_write for changes.");
    const p = pick(ctx, a.connection);
    const sql = prepareSql(a.sql);
    if (!sql) throw new AppError("invalid", "empty_statement", "Empty statement.");
    const reason = writeReason(sql);
    if (reason) throw new AppError("invalid", "refused", `Refused: ${reason}. Use sql_write for changes.`);
    const saveTo = a.saveTo?.trim();
    if (saveTo) await checkSaveTo(saveTo);
    const maxRows = clamp(a.maxRows, 50, 1, saveTo ? 100_000 : 1000);
    const maxCell = clamp(a.maxCell, 200, 20, 5000);
    const started = Date.now();
    let r;
    try {
      r = await p.sessions.withRead(p.conn.id, sql, { maxRows, signal: ctx.signal, totalMs: clamp(a.timeoutMs, 60_000, 1000, 600_000) });
    } catch (e) {
      const err = await withHints(e, p, sql, ctx.signal);
      record(ctx, p, sql, false, started, null, err instanceof Error ? err.message : String(err));
      throw err;
    }
    const ms = Date.now() - started;
    const note = r.note ? `\n${r.note}` : "";
    const columns = r.columns.map((c) => c.name);
    const rows = r.rows.slice(0, maxRows);
    const more = r.truncated || r.rows.length > maxRows;
    record(ctx, p, sql, false, started, columns.length ? rows.length : r.rowsAffected, null);
    if (columns.length === 0) return `[${p.conn.name}] ${r.rowsAffected} rows affected, ${ms} ms.${note}`;
    const moreText = (max: number) => `, more rows exist (maxRows=${maxRows}; narrow the query or raise maxRows up to ${max})`;
    if (saveTo) {
      const body = a.format === "json" ? jsonRows(columns, rows, maxCell) : tsv(columns, rows, maxCell);
      await saveFile(saveTo, `${body}\n`);
      const preview = [columns.join("\t"), ...rows.slice(0, 3).map((x) => tsvRow(x, maxCell))].join("\n");
      return {
        text: `[${p.conn.name}] ${plural(rows.length)} saved to ${saveTo} (${body.length} chars, ${ms} ms)${more ? moreText(100_000) : ""}\n${preview}${note}`,
        hint: "Lower maxCell.",
      };
    }
    const body = a.format === "json" ? jsonRows(columns, rows, maxCell) : tsv(columns, rows, maxCell);
    return {
      text: `[${p.conn.name}] ${plural(rows.length)}, ${ms} ms${more ? moreText(1000) : ""}\n${body}${note}`,
      hint: "Lower maxRows or maxCell, or select fewer columns.",
    };
  },
});

// ---- sql_write ----

const writeInput = z.object({
  connection: connectionArg,
  sql: z.string().optional().describe("One statement: DML, DDL or a PL/SQL block. Give sql or statements, not both."),
  statements: z.array(z.string()).max(100).optional().describe("1-100 DML statements (insert, update, delete, merge) executed and committed together."),
  timeoutMs: z.number().optional().describe("Cancel after this long (default 60000, 1000-600000)."),
  expectRows: z.number().optional().describe("Total rows the DML must affect (0-1000000); a different count rolls back and commits nothing."),
});

const CONFIRM_TITLE = "Claude wants to run a destructive statement";

async function confirmDestructive(ctx: ToolCtx, conn: DataConnection, risky: string[]): Promise<void> {
  const ac = new AbortController();
  let timedOut = false;
  const onAbort = () => ac.abort();
  ctx.signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, confirmWaitMs);
  const session = ctx.caller.launchId ? `\nSession: ${ctx.caller.launchId}` : "";
  const list = risky.join("\n");
  try {
    const r = await ctx.mctx.confirm.ask(
      { title: CONFIRM_TITLE, message: `${conn.name}${session}\n${list.length > 600 ? `${list.slice(0, 600)}…` : list}`, ok: "Run", danger: true },
      { signal: ac.signal },
    );
    if (r.ok) return;
    if (ctx.signal.aborted) throw new AppError("internal", "aborted", "The call was cancelled; nothing was run.");
    const why = timedOut ? "No answer in time" : r.reason === "noWindow" ? "No window to confirm" : "The user declined the statement";
    throw new AppError("forbidden", "refused_by_user", `${why}; nothing was run.`);
  } finally {
    clearTimeout(timer);
    ctx.signal.removeEventListener("abort", onAbort);
  }
}

const write = tool<ToolCtx, typeof writeInput>({
  name: "sql_write",
  title: "Write SQL",
  description:
    "Insert, update, delete or change data or schema on a saved Oracle connection (DML, DDL, PL/SQL). Executes and commits in one step; any failure rolls back. Pass sql (one statement) or statements (DML only, committed together). Use expectRows to guard the number of rows changed. Only write to a database the user named. Destructive statements wait for the user's confirmation in the app.",
  input: writeInput,
  annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: true },
  quitGuard: () => undefined,
  async handler(ctx, a) {
    if ((a.sql === undefined) === (a.statements === undefined)) throw invalid("Pass sql or statements, not both.");
    const p = pick(ctx, a.connection, true);
    const raw = a.sql !== undefined ? [a.sql] : a.statements!;
    const prepared = raw.map(prepareSql);
    if (prepared.length === 0 || prepared.some((s) => !s)) throw new AppError("invalid", "empty_statement", "Empty statement.");
    const kinds = prepared.map(statementKind);
    if (a.statements !== undefined && kinds.some((k) => k !== "dml")) throw invalid("statements takes DML only (insert, update, delete, merge); run DDL or PL/SQL as a single sql.");
    const expectRows = a.expectRows === undefined ? undefined : clamp(a.expectRows, 0, 0, 1_000_000);
    if (expectRows !== undefined && kinds.some((k) => k !== "dml")) throw invalid("expectRows applies to DML only.");
    if (p.conn.readOnlyAccount) throw new AppError("forbidden", "read_only_account", `${p.conn.name} is marked read-only; sql_write refused.`);
    const cfg = ctx.mctx.config.get() as { data?: { sql?: { confirmDestructive?: boolean } } };
    if (cfg.data?.sql?.confirmDestructive !== false) {
      const risky = prepared.flatMap(destructiveStatements);
      if (risky.length) await confirmDestructive(ctx, p.conn, risky);
    }
    const started = Date.now();
    const sql = prepared.join(";\n");
    try {
      const results = await p.sessions.write(p.conn.id, prepared as string[], { totalMs: clamp(a.timeoutMs, 60_000, 1000, 600_000), signal: ctx.signal, expectRows });
      const ms = Date.now() - started;
      const total = results.reduce((n, r) => n + r.rowsAffected, 0);
      record(ctx, p, sql, true, started, total, null);
      const kind = kinds[0];
      if (a.sql !== undefined && kind === "ddl") {
        clearSchemaCache(p.conn.id);
        return `[${p.conn.name}] done, ${ms} ms. DDL auto-committed by Oracle; rollback is not possible.`;
      }
      if (a.sql !== undefined && kind !== "dml" && kind !== "query") return `[${p.conn.name}] done, ${ms} ms. PL/SQL may have committed; state unknown.`;
      return `[${p.conn.name}] committed: ${total} rows affected, ${ms} ms.`;
    } catch (e) {
      const err = fail(e, p.conn);
      record(ctx, p, sql, true, started, null, err instanceof Error ? err.message : String(err));
      if (err instanceof AppError && WRAPPED.has(err.code)) {
        throw new AppError("internal", "sql_rolled_back", `${err.message}; rolled back, nothing changed.`, err.detail);
      }
      throw err;
    }
  },
});

// ---- sql_schema ----

const schemaInput = z.object({
  connection: connectionArg,
  owner: z.string().optional().describe("Schema owner (default: the connection user)."),
  filter: z.string().optional().describe("Up to 10 comma-separated table name alternatives: case-insensitive substring; * is a wildcard and then the whole name must match."),
  columns: z.boolean().optional().describe("Show columns (default true); false lists only the table names."),
  limit: z.number().optional().describe("Most tables listed (default 40, 1-500)."),
});

const schema = tool<ToolCtx, typeof schemaInput>({
  name: "sql_schema",
  title: "SQL schema",
  description: "Tables and views of a schema with their columns, one line each: NAME [view] (COL TYPE, ...; ! after the type = NOT NULL). Filter by name to keep it short; the owner defaults to the connection user.",
  input: schemaInput,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  async handler(ctx, a) {
    const p = pick(ctx, a.connection);
    const limit = clamp(a.limit, 40, 1, 500);
    const showColumns = a.columns !== false;
    const filter = a.filter?.split(",").map((f) => f.trim()).filter(Boolean).slice(0, 10);
    try {
      const r = await querySchema(p.sessions, p.conn.id, { owner: a.owner, filter, columns: showColumns, limit, signal: ctx.signal });
      const head = [
        `[${p.conn.name}] owner ${r.owner}: ${r.hits} of ${r.total} tables`,
        r.hits > limit ? `showing ${limit}, narrow with filter or raise limit` : "",
        r.truncated ? "column list was cut by the server limit" : "",
        !a.owner && r.owners.length ? `other owners: ${r.owners.join(", ")}${r.moreOwners ? ", ..." : ""}` : "",
      ].filter(Boolean);
      const lines = r.tables.map((t) => `${t.name}${t.kind === "view" ? " [view]" : ""}${showColumns ? ` (${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : "!"}`).join(", ")})` : ""}`);
      return { text: `${head.join("; ")}\n${lines.join("\n")}`, hint: "Use filter, columns=false or a lower limit." };
    } catch (e) {
      throw fail(e, p.conn);
    }
  },
});

// ---- sql_table ----

const tableInput = z.object({
  connection: connectionArg,
  name: z.string().describe("Table name, or up to 10 comma-separated; OWNER.NAME allowed."),
  owner: z.string().optional().describe("Schema owner for names without one (default: the connection user)."),
  ddl: z.boolean().optional().describe("Include the DDL (default true; it can be long)."),
});

function tableBlock(conn: string, d: TableDetails, withDdl: boolean): string {
  const out = [`[${conn}] ${d.owner}.${d.name}`];
  out.push(`indexes: ${d.indexes.length ? d.indexes.map((i) => `${i.name}${i.unique ? " unique" : ""}(${i.columns.join(", ")})`).join("; ") : "none"}`);
  out.push(d.constraints.length ? "constraints:" : "constraints: none");
  for (const c of d.constraints) {
    out.push(`  ${c.type} ${c.name} (${c.columns.join(", ")})${c.condition ? ` ${c.condition}` : ""}${c.references ? ` -> ${c.references.owner}.${c.references.table}(${c.references.columns.join(", ")})` : ""}`);
  }
  if (withDdl) out.push(d.ddl ? `ddl:\n${d.ddl}` : "ddl: not readable by this user");
  return out.join("\n");
}

const table = tool<ToolCtx, typeof tableInput>({
  name: "sql_table",
  title: "SQL table",
  description: "Indexes, constraints (primary, unique, foreign keys, checks) and the DDL of one or several tables (up to 10 names, comma-separated).",
  input: tableInput,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  async handler(ctx, a) {
    const p = pick(ctx, a.connection);
    const names = a.name.split(",").map((n) => n.trim()).filter(Boolean);
    if (names.length === 0) throw invalid("Pass a table name.");
    if (names.length > MAX_TABLE_NAMES) throw invalid(`Pass at most ${MAX_TABLE_NAMES} names.`);
    try {
      const defaultOwner = a.owner?.trim() ? a.owner.trim().toUpperCase() : await currentOwner(p.sessions, p.conn.id, ctx.signal);
      const blocks: string[] = [];
      const missing: string[] = [];
      for (const raw of names) {
        const { owner, name } = splitName(raw, defaultOwner);
        const d = await queryTable(p.sessions, p.conn.id, owner, name, a.ddl !== false, ctx.signal);
        if (d) {
          blocks.push(tableBlock(p.conn.name, d, a.ddl !== false));
          continue;
        }
        let hint = "";
        try {
          const hits = closest(name, await tableNames(p.sessions, p.conn.id, owner, ctx.signal));
          if (hits.length) hint = ` Did you mean: ${hits.join(", ")}?`;
        } catch {
          hint = "";
        }
        const text = `Table ${owner}.${name} not found.${hint}`;
        missing.push(text);
        blocks.push(`table_not_found: ${text}`);
      }
      if (missing.length === names.length) throw new AppError("notfound", "table_not_found", missing.join("\n"));
      return { text: blocks.join("\n\n"), hint: "Pass ddl=false." };
    } catch (e) {
      throw fail(e, p.conn);
    }
  },
});

// ---- sql_explain ----

const explainInput = z.object({
  connection: connectionArg,
  sql: z.string().describe("The statement to explain (it is not run)."),
});

const explain = tool<ToolCtx, typeof explainInput>({
  name: "sql_explain",
  title: "SQL explain plan",
  description: "The execution plan of a SELECT or DML statement as an indented tree with cost, rows and predicates. The statement is not run and nothing is committed.",
  input: explainInput,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  async handler(ctx, a) {
    const p = pick(ctx, a.connection);
    const sql = prepareSql(a.sql);
    if (!sql) throw new AppError("invalid", "empty_statement", "Empty statement.");
    try {
      const plan = await queryExplain(p.sessions, p.conn.id, sql, ctx.signal);
      return `[${p.conn.name}] plan\n${planText(plan) || "(no plan rows)"}`;
    } catch (e) {
      throw await withHints(e, p, sql, ctx.signal);
    }
  },
});

export const sqlTools = [run, write, schema, table, explain];
