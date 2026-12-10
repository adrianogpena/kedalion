import { AppError } from "@kedalion/contract";
import type { DataStore } from "@kedalion/contract/data-store";
import { connectOracle, type Connect, type DbConnection, type DbCreds, type ExecOpts, type ExecResult, type RowStream } from "./driver";
import { mapError } from "./errors";
import { altersSession, callsUserCode, isWithPlsql, prepareSql, statementKind, type StatementKind } from "./prepare";

export const READ_ONLY_NOTE = "note: this connection is not marked read-only.";
export const READ_ONLY_GUIDANCE = "Tick this only if the account has no write grants; a SELECT can still call a function that commits.";

export interface SessionCreds extends DbCreds {
  readOnlyAccount: boolean;
}

export interface SessionDeps {
  /** Resolves a saved connection id to credentials (throws `notfound` for an unknown id). */
  creds(connectionId: string): Promise<SessionCreds>;
  connect?: Connect;
  /** Total time of one statement before `break()`, default 120 s. */
  totalMs?: number;
  /** Driver `callTimeout` in seconds per round trip, default 60. */
  callTimeoutSec?: number;
  now?: () => number;
}

export interface RunOpts extends ExecOpts {
  totalMs?: number;
}

export interface WriteOpts extends RunOpts {
  /** Total rows affected that the statements must report; a mismatch rolls back. */
  expectRows?: number;
}

export interface ReadResult extends ExecResult {
  readOnlyAccount: boolean;
  /** `READ_ONLY_NOTE` when the connection is not marked read-only, else null. */
  note: string | null;
}

export interface UiRun {
  kind: StatementKind | "empty";
  result: ExecResult | null;
}

export interface UiStatus {
  connected: boolean;
  pending: boolean;
  /** A statement is executing or a result stream is open. */
  busy: boolean;
  /** Epoch ms of the first uncommitted change. */
  since: number | null;
}

export interface UiStream extends RowStream {
  /** Ends the stream and frees the session; idempotent. */
  close(): Promise<void>;
}

/** Builds the `creds` dependency from the `data` store; `connectString` comes from `parseOracleUrl(url).connectString`. */
export function storeCreds(store: DataStore, connectString: (url: string) => string): SessionDeps["creds"] {
  return async (id) => {
    const c = store.connections.get(id);
    if (!c) throw new AppError("notfound", "dbNotFound", "That connection does not exist.");
    const password = (await store.connections.resolvePassword(id)) ?? "";
    return { connectString: connectString(c.url), user: c.user, password, readOnlyAccount: c.readOnlyAccount };
  };
}

interface Slot {
  conn: DbConnection | null;
  busy: boolean;
}

interface Pool {
  slots: Slot[];
  waiters: ((s: Slot) => void)[];
}

interface UiSession {
  conn: DbConnection | null;
  tail: Promise<void>;
  since: number | null;
  holders: number;
}

const MCP_CONNECTIONS = 2;

/** Columns: id, parent_id, depth, operation, options, object_owner, object_name, cost, cardinality, access_predicates, filter_predicates. */
const PLAN_QUERY =
  "SELECT id, parent_id, depth, operation, options, object_owner, object_name, cost, cardinality, access_predicates, filter_predicates FROM plan_table ORDER BY id";

const quiet = (p: Promise<unknown>): void => void p.catch(() => {});

export class SessionManager {
  private readonly connect: Connect;
  private readonly now: () => number;
  private readonly pools = new Map<string, Pool>();
  private readonly uis = new Map<string, UiSession>();

  constructor(private readonly deps: SessionDeps) {
    this.connect = deps.connect ?? connectOracle;
    this.now = deps.now ?? Date.now;
  }

  private async open(creds: SessionCreds): Promise<DbConnection> {
    try {
      return await this.connect({ ...creds, callTimeout: this.deps.callTimeoutSec ?? 60 });
    } catch (e) {
      throw mapError(e, creds);
    }
  }

  /** Runs `fn` with a total-time timer and abort signal that both call `break()`. */
  private async guard<T>(conn: DbConnection, creds: SessionCreds, sql: string, opts: RunOpts | undefined, fn: () => Promise<T>): Promise<T> {
    if (opts?.signal?.aborted) throw new AppError("invalid", "aborted", "The statement was cancelled.");
    const totalMs = opts?.totalMs ?? this.deps.totalMs ?? 120_000;
    let timedOut = false;
    let aborted = false;
    const timer = setTimeout(() => {
      timedOut = true;
      quiet(conn.break());
    }, totalMs);
    const onAbort = () => {
      aborted = true;
      quiet(conn.break());
    };
    opts?.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await fn();
    } catch (e) {
      if (timedOut) throw new AppError("invalid", "timeout", `The statement ran longer than ${Math.round(totalMs / 1000)} s and was cancelled.`);
      if (aborted) throw new AppError("invalid", "aborted", "The statement was cancelled.");
      throw mapError(e, { ...creds, sql });
    } finally {
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onAbort);
    }
  }

  // ---- mcp client ----

  private pool(id: string): Pool {
    let p = this.pools.get(id);
    if (!p) {
      p = { slots: Array.from({ length: MCP_CONNECTIONS }, () => ({ conn: null, busy: false })), waiters: [] };
      this.pools.set(id, p);
    }
    return p;
  }

  private acquire(pool: Pool): Promise<Slot> {
    const free = pool.slots.find((s) => !s.busy);
    if (free) {
      free.busy = true;
      return Promise.resolve(free);
    }
    return new Promise((resolve) => pool.waiters.push(resolve));
  }

  private async release(pool: Pool, slot: Slot, recreate: boolean): Promise<void> {
    if (recreate && slot.conn) {
      const old = slot.conn;
      slot.conn = null;
      quiet(old.close());
    }
    const next = pool.waiters.shift();
    if (next) next(slot);
    else slot.busy = false;
  }

  /** Leases one of the two `mcp` connections; it is closed and recreated after an error or when `mark()` was called. */
  private async lease<T>(id: string, fn: (conn: DbConnection, creds: SessionCreds, mark: () => void) => Promise<T>): Promise<T> {
    const creds = await this.deps.creds(id);
    const pool = this.pool(id);
    const slot = await this.acquire(pool);
    let recreate = false;
    try {
      if (slot.conn) {
        try {
          await slot.conn.ping();
        } catch {
          quiet(slot.conn.close());
          slot.conn = null;
        }
      }
      slot.conn ??= await this.open(creds);
      return await fn(slot.conn, creds, () => (recreate = true));
    } catch (e) {
      recreate = true;
      throw e;
    } finally {
      await this.release(pool, slot, recreate);
    }
  }

  /** Read wrap: `SET TRANSACTION READ ONLY`, the query, `ROLLBACK`. */
  async withRead(connectionId: string, sql: string, opts?: RunOpts): Promise<ReadResult> {
    const stmt = prepareSql(sql);
    if (!stmt) throw new AppError("invalid", "empty", "The statement is empty.");
    if (statementKind(stmt) !== "query") throw new AppError("invalid", "refused", "This tool runs SELECT and WITH only.");
    if (isWithPlsql(stmt)) throw new AppError("invalid", "refused", "WITH FUNCTION and WITH PROCEDURE are not allowed in a read.");
    const userCode = callsUserCode(stmt);
    return this.lease(connectionId, async (conn, creds, mark) => {
      if (userCode) mark();
      const result = await this.guard(conn, creds, stmt, opts, async () => {
        await conn.execute("SET TRANSACTION READ ONLY");
        const r = await conn.execute(stmt, [], opts);
        await conn.rollback();
        return r;
      });
      return { ...result, readOnlyAccount: creds.readOnlyAccount, note: creds.readOnlyAccount ? null : READ_ONLY_NOTE };
    });
  }

  /** Atomic write: every statement, then commit; any failure rolls back. `expectRows` is checked before the commit. */
  async write(connectionId: string, statements: string[], opts?: WriteOpts): Promise<ExecResult[]> {
    const prepared = statements.map(prepareSql);
    if (prepared.length === 0 || prepared.some((s) => !s)) throw new AppError("invalid", "empty", "The statement is empty.");
    return this.lease(connectionId, async (conn, creds, mark) => {
      if (creds.readOnlyAccount) throw new AppError("forbidden", "readOnlyAccount", "This connection is marked read-only; sql_write is refused.");
      try {
        const results = await this.guard(conn, creds, prepared.join(";\n"), opts, async () => {
          const out: ExecResult[] = [];
          for (const s of prepared) out.push(await conn.execute(s, [], opts));
          const total = out.reduce((n, r) => n + r.rowsAffected, 0);
          if (opts?.expectRows !== undefined && total !== opts.expectRows) {
            throw new AppError("internal", "sql_rows_mismatch", `${total} rows affected, expected ${opts.expectRows}; rolled back, nothing changed.`);
          }
          await conn.commit();
          return out;
        });
        if (prepared.some(altersSession)) mark();
        return results;
      } catch (e) {
        quiet(conn.rollback());
        throw e;
      }
    });
  }

  /** EXPLAIN PLAN writes `PLAN_TABLE`: it runs on a throwaway connection that is rolled back and closed. */
  async explain(connectionId: string, sql: string, opts?: RunOpts): Promise<ExecResult> {
    const stmt = prepareSql(sql);
    if (!stmt) throw new AppError("invalid", "empty", "The statement is empty.");
    const creds = await this.deps.creds(connectionId);
    const conn = await this.open(creds);
    try {
      return await this.guard(conn, creds, stmt, opts, async () => {
        await conn.execute(`EXPLAIN PLAN FOR ${stmt}`);
        return conn.execute(PLAN_QUERY, [], opts);
      });
    } finally {
      await conn.rollback().catch(() => {});
      quiet(conn.close());
    }
  }

  // ---- ui client ----

  private session(id: string): UiSession {
    let s = this.uis.get(id);
    if (!s) {
      s = { conn: null, tail: Promise.resolve(), since: null, holders: 0 };
      this.uis.set(id, s);
    }
    return s;
  }

  private lock(s: UiSession): Promise<() => void> {
    const prev = s.tail;
    let release!: () => void;
    s.tail = new Promise<void>((r) => (release = r));
    s.holders++;
    return prev.then(() => {
      let freed = false;
      return () => {
        if (freed) return;
        freed = true;
        s.holders--;
        release();
      };
    });
  }

  /** The session's connection; a lost one with pending changes is reported once, never silently replaced. */
  private async uiConn(s: UiSession, creds: SessionCreds): Promise<DbConnection> {
    if (s.conn) {
      try {
        await s.conn.ping();
        return s.conn;
      } catch {
        quiet(s.conn.close());
        s.conn = null;
        if (s.since !== null) {
          s.since = null;
          throw new AppError("invalid", "dbSessionLost", "The connection was lost; the uncommitted changes are gone. Run the statement again to reconnect.");
        }
      }
    }
    s.conn = await this.open(creds);
    return s.conn;
  }

  private track(s: UiSession, kind: StatementKind): void {
    if (kind === "dml" || kind === "other") s.since ??= this.now();
    else if (kind === "ddl" || kind === "end") s.since = null;
  }

  private async uiLocked<T>(id: string, fn: (s: UiSession, creds: SessionCreds) => Promise<T>): Promise<T> {
    const creds = await this.deps.creds(id);
    const s = this.session(id);
    const release = await this.lock(s);
    try {
      return await fn(s, creds);
    } finally {
      release();
    }
  }

  readonly ui = {
    run: (connectionId: string, sql: string, opts?: RunOpts): Promise<UiRun> =>
      this.uiLocked(connectionId, async (s, creds) => {
        const stmt = prepareSql(sql);
        if (!stmt) return { kind: "empty", result: null };
        const kind = statementKind(stmt);
        const conn = await this.uiConn(s, creds);
        const result = await this.guard(conn, creds, stmt, opts, () => conn.execute(stmt, opts?.binds ?? [], opts));
        this.track(s, kind);
        return { kind, result };
      }),

    /** Holds the session until the rows end or `close()` is called. */
    stream: async (connectionId: string, sql: string, opts?: RunOpts): Promise<UiStream> => {
      const creds = await this.deps.creds(connectionId);
      const s = this.session(connectionId);
      const release = await this.lock(s);
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          release();
        }
      };
      try {
        const stmt = prepareSql(sql);
        if (!stmt) throw new AppError("invalid", "empty", "The statement is empty.");
        const conn = await this.uiConn(s, creds);
        const stream = await this.guard(conn, creds, stmt, opts, () => conn.queryStream(stmt, opts?.binds ?? [], opts));
        const rows = (async function* () {
          try {
            yield* stream.rows;
          } finally {
            finish();
          }
        })();
        const close = async () => {
          if (!done) quiet(conn.break());
          finish();
          await rows.return(undefined).catch(() => {});
        };
        opts?.signal?.addEventListener("abort", () => void close(), { once: true });
        return { columns: stream.columns, rows, close };
      } catch (e) {
        finish();
        throw e;
      }
    },

    commit: (connectionId: string): Promise<void> =>
      this.uiLocked(connectionId, async (s) => {
        await s.conn?.commit();
        s.since = null;
      }),

    rollback: (connectionId: string): Promise<void> =>
      this.uiLocked(connectionId, async (s) => {
        await s.conn?.rollback();
        s.since = null;
      }),

    status: (connectionId: string): UiStatus => {
      const s = this.uis.get(connectionId);
      return { connected: !!s?.conn, pending: s?.since != null, busy: (s?.holders ?? 0) > 0, since: s?.since ?? null };
    },

    /** Rolls back and closes the session. */
    disconnect: (connectionId: string): Promise<void> => this.closeUi(connectionId),
  };

  private async closeUi(id: string): Promise<void> {
    const s = this.uis.get(id);
    if (!s) return;
    const release = await this.lock(s);
    try {
      const conn = s.conn;
      s.conn = null;
      s.since = null;
      if (conn) {
        await conn.rollback().catch(() => {});
        await conn.close().catch(() => {});
      }
    } finally {
      release();
    }
    this.uis.delete(id);
  }

  // ---- lifecycle ----

  /** `ui` sessions with uncommitted changes (the quit guard). */
  pending(): { connectionId: string; since: number }[] {
    return [...this.uis].filter(([, s]) => s.since !== null).map(([connectionId, s]) => ({ connectionId, since: s.since! }));
  }

  /** After a save that changed url, user or password: closes the idle `mcp` connections and a `ui` session without pending changes. */
  async closeIdle(connectionId: string): Promise<void> {
    const pool = this.pools.get(connectionId);
    for (const slot of pool?.slots ?? []) {
      if (!slot.busy && slot.conn) {
        const c = slot.conn;
        slot.conn = null;
        quiet(c.close());
      }
    }
    if (this.uis.get(connectionId)?.since == null) await this.closeUi(connectionId);
  }

  /** Deleting a connection: closes all its sessions. */
  async drop(connectionId: string): Promise<void> {
    const pool = this.pools.get(connectionId);
    this.pools.delete(connectionId);
    for (const slot of pool?.slots ?? []) if (slot.conn) quiet(slot.conn.close());
    await this.closeUi(connectionId);
  }

  /** Rolls back and closes every `ui` session. */
  async closeUis(): Promise<void> {
    for (const id of [...this.uis.keys()]) await this.closeUi(id);
  }

  /** Opens and closes a connection with the given credentials (the Settings > Data test). */
  async test(creds: SessionCreds): Promise<void> {
    const conn = await this.open(creds);
    await conn.close().catch(() => {});
  }

  async closeAll(): Promise<void> {
    for (const id of [...this.pools.keys()]) await this.drop(id);
    for (const id of [...this.uis.keys()]) await this.closeUi(id);
  }
}
