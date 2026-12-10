import { randomUUID } from "node:crypto";
import { AppError, route } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { connectStringFor, sqlRouteDeps, sqlSessions } from "./host";
import { clearSchemaCache, queryExplain, querySchema } from "./introspect";
import { planText } from "./format";
import { appendSqlLog } from "./log";
import { prepareSql, statementKind } from "./prepare";

const connection = z.string().min(1).max(64);
const runIdSchema = z.string().regex(/^[\w-]{1,64}$/);
const owner = z.string().regex(/^[A-Za-z0-9_$#]{1,128}$/);
const rec = z.looseObject({});
const okOut = z.strictObject({ ok: z.literal(true), log: z.string() });
const byConnection = z.strictObject({ connection });

export const sqlRunRoute = route({
  id: "data.sql.run",
  input: z.strictObject({
    connection,
    sql: z.string().max(1_000_000),
    runId: runIdSchema.optional(),
    maxRows: z.number().int().min(1).max(100_000).optional(),
    params: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])).max(1000).optional(),
  }),
  output: z.null(),
  stream: z.union([
    z.strictObject({ $run: z.string() }),
    z.strictObject({ $columns: z.array(z.strictObject({ name: z.string(), kind: z.enum(["number", "date", "binary", "text"]), timestamp: z.boolean().optional() })) }),
    z.array(z.unknown()),
    z.strictObject({ $log: z.string(), kind: z.enum(["info", "error"]) }),
    z.strictObject({ $truncated: z.literal(true) }),
  ]),
  bodyCap: 16_000_000,
});
export const sqlCancelRoute = route({
  id: "data.sql.cancel",
  input: z.strictObject({ connection, runId: runIdSchema }),
  output: z.strictObject({ cancelled: z.boolean() }),
});
export const sqlCommitRoute = route({ id: "data.sql.commit", input: byConnection, output: okOut });
export const sqlRollbackRoute = route({ id: "data.sql.rollback", input: byConnection, output: okOut });
export const sqlDisconnectRoute = route({ id: "data.sql.disconnect", input: byConnection, output: okOut });
export const sqlStatusRoute = route({
  id: "data.sql.status",
  input: byConnection,
  output: z.strictObject({ connected: z.boolean(), pending: z.boolean(), busy: z.boolean(), pendingAgeMs: z.number().nullable() }),
});
export const sqlExplainRoute = route({
  id: "data.sql.explain",
  input: z.strictObject({ connection, sql: z.string().max(1_000_000) }),
  output: z.strictObject({ plan: z.array(rec), text: z.string() }),
});
export const sqlSchemaRoute = route({
  id: "data.sql.schema",
  input: z.strictObject({ connection, owner: owner.optional(), refresh: z.boolean().optional() }),
  output: rec,
});
export const connectionsTestRoute = route({
  id: "data.connections.test",
  input: z.strictObject({
    id: z.string().max(64).optional(),
    url: z.string().max(1000),
    user: z.string().max(1000),
    password: z.string().max(5000).optional(),
  }),
  output: z.union([z.strictObject({ ok: z.literal(true) }), z.strictObject({ ok: z.literal(false), code: z.string(), message: z.string() })]),
});

export const sqlRouteDefs = [
  sqlRunRoute,
  sqlCancelRoute,
  sqlCommitRoute,
  sqlRollbackRoute,
  sqlDisconnectRoute,
  sqlStatusRoute,
  sqlExplainRoute,
  sqlSchemaRoute,
  connectionsTestRoute,
] as const;

const runs = new Map<string, { connection: string; abort: AbortController }>();

const BANNER_CODES = new Set(["dbLogin", "dbUnreachable", "dbNotFound"]);

const plural = (n: number) => `${n} row${n === 1 ? "" : "s"}`;

function logUi(connectionId: string, sql: string, write: boolean, started: number, rows: number | null, error: string | null): void {
  const store = sqlRouteDeps.get().store();
  if (!store) return;
  appendSqlLog(store, { source: "ui", caller: "", write, connectionId, sql, at: started, ms: Date.now() - started, rows, error }, sqlRouteDeps.get().warn);
}

async function* runStatement(input: { connection: string; sql: string; runId?: string; maxRows?: number; params?: unknown[] }, signal: AbortSignal): AsyncGenerator<unknown> {
  const deps = sqlRouteDeps.get();
  const sessions = sqlSessions.get();
  const runId = input.runId ?? randomUUID();
  if (runs.has(runId)) throw new AppError("invalid", "runIdInUse", "That run id is already running.");
  const abort = new AbortController();
  runs.set(runId, { connection: input.connection, abort });
  const onAbort = () => abort.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  const started = Date.now();
  const stmt = prepareSql(input.sql);
  let write = false;
  let rows: number | null = null;
  try {
    yield { $run: runId };
    if (!stmt) {
      yield { $log: "Nothing to run.", kind: "info" };
      return;
    }
    const kind = statementKind(stmt);
    write = kind !== "query";
    const opts = { signal: abort.signal, binds: input.params };
    try {
      if (kind === "query") {
        const limit = Math.min(input.maxRows ?? deps.maxRows(), deps.maxRows());
        const st = await sessions.ui.stream(input.connection, input.sql, opts);
        let count = 0;
        let truncated = false;
        try {
          yield { $columns: st.columns.map((c) => ({ name: c.name, kind: c.type, ...(c.timestamp ? { timestamp: true } : {}) })) };
          for await (const row of st.rows) {
            if (count >= limit) {
              truncated = true;
              break;
            }
            count++;
            yield row;
          }
        } finally {
          await st.close();
        }
        rows = count;
        if (abort.signal.aborted) {
          yield { $log: "Cancelled.", kind: "error" };
          logUi(input.connection, stmt, false, started, rows, "Cancelled.");
          return;
        }
        if (truncated) yield { $truncated: true };
        yield { $log: `${plural(count)}, ${Date.now() - started} ms${truncated ? `, more rows exist (limit ${limit})` : ""}.`, kind: "info" };
      } else {
        const r = await sessions.ui.run(input.connection, input.sql, opts);
        const ms = Date.now() - started;
        const n = r.result?.rowsAffected ?? 0;
        rows = kind === "dml" ? n : null;
        const text =
          kind === "dml"
            ? `${plural(n)} affected, ${ms} ms. Not committed.`
            : kind === "ddl"
              ? `Done, ${ms} ms. DDL is committed by Oracle; rollback is not possible.`
              : kind === "end"
                ? /^\s*commit/i.test(stmt)
                  ? `Committed, ${ms} ms.`
                  : `Rolled back, ${ms} ms.`
                : `Done, ${ms} ms. Changes may be pending.`;
        yield { $log: text, kind: "info" };
      }
      logUi(input.connection, stmt, write, started, rows, null);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      logUi(input.connection, stmt, write, started, null, e.message);
      if (BANNER_CODES.has(e.code)) throw e;
      yield { $log: e.message, kind: "error" };
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    runs.delete(runId);
  }
}

async function testConnection(i: { id?: string; url: string; user: string; password?: string }) {
  const deps = sqlRouteDeps.get();
  const fail = (code: string, message: string) => ({ ok: false as const, code, message });
  try {
    const store = deps.store();
    const saved = i.id === undefined ? undefined : store?.connections.get(i.id);
    if (i.id !== undefined && !saved) return fail("dbNotFound", "That connection does not exist.");
    const url = i.url.trim();
    const user = i.user.trim();
    if (!/^\S{1,128}$/.test(user)) return fail("dbBadUser", "The user must have 1 to 128 characters, without spaces.");
    const connectString = connectStringFor(url);
    let password = i.password ?? "";
    if (i.password === undefined || i.password === "") {
      const same = !!saved && saved.url === url && saved.user === user;
      if (saved && same) password = (await store!.connections.resolvePassword(saved.id)) ?? "";
      else if (saved?.password) return fail("passwordRequired", "Enter the password again after changing the URL or user.");
    }
    await sqlSessions.get().test({ connectString, user, password, readOnlyAccount: false });
    return { ok: true as const };
  } catch (e) {
    if (e instanceof AppError) return fail(e.code, e.message);
    return fail("dbError", e instanceof Error ? (e.message.split("\n")[0] ?? "Database error.") : "Database error.");
  }
}

const ok = (log: string) => ({ ok: true as const, log });

/** The `data.sql.*` routes of the `ui` client and `data.connections.test`; the data module adds them to its routes. */
export const sqlRoutes: RouteImpl[] = [
  { def: sqlRunRoute, handler: (i: never, ctx: { signal: AbortSignal }) => runStatement(i, ctx.signal) },
  {
    def: sqlCancelRoute,
    handler: (i: { connection: string; runId: string }) => {
      const r = runs.get(i.runId);
      if (!r || r.connection !== i.connection) return { cancelled: false };
      r.abort.abort();
      return { cancelled: true };
    },
  },
  {
    def: sqlCommitRoute,
    handler: async (i: { connection: string }) => {
      const started = Date.now();
      const had = sqlSessions.get().ui.status(i.connection).pending;
      await sqlSessions.get().ui.commit(i.connection);
      if (had) logUi(i.connection, "COMMIT", true, started, null, null);
      return ok("Committed.");
    },
  },
  {
    def: sqlRollbackRoute,
    handler: async (i: { connection: string }) => {
      const started = Date.now();
      const had = sqlSessions.get().ui.status(i.connection).pending;
      await sqlSessions.get().ui.rollback(i.connection);
      if (had) logUi(i.connection, "ROLLBACK", true, started, null, null);
      return ok("Rolled back.");
    },
  },
  {
    def: sqlDisconnectRoute,
    handler: async (i: { connection: string }) => {
      await sqlSessions.get().ui.disconnect(i.connection);
      return ok("disconnected");
    },
  },
  {
    def: sqlStatusRoute,
    handler: (i: { connection: string }) => {
      const s = sqlSessions.get().ui.status(i.connection);
      return { connected: s.connected, pending: s.pending, busy: s.busy, pendingAgeMs: s.since === null ? null : Math.max(0, Date.now() - s.since) };
    },
  },
  {
    def: sqlExplainRoute,
    handler: async (i: { connection: string; sql: string }, ctx: { signal: AbortSignal }) => {
      const plan = await queryExplain(sqlSessions.get(), i.connection, i.sql, ctx.signal);
      return { plan, text: planText(plan) };
    },
  },
  {
    def: sqlSchemaRoute,
    handler: async (i: { connection: string; owner?: string; refresh?: boolean }, ctx: { signal: AbortSignal }) => {
      if (i.refresh) clearSchemaCache(i.connection);
      return querySchema(sqlSessions.get(), i.connection, { owner: i.owner, columns: true, limit: 500, signal: ctx.signal });
    },
  },
  { def: connectionsTestRoute, handler: (i: { id?: string; url: string; user: string; password?: string }) => testConnection(i) },
];

/** Quit guard text of the data module, empty when no `ui` transaction is pending. */
export function pendingTransactionText(): string | undefined {
  if (!sqlSessions.ready) return undefined;
  return sqlSessions.get().pending().length > 0 ? "An uncommitted SQL transaction will be rolled back." : undefined;
}
