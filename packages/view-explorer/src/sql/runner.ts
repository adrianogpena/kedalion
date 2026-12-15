/** Runs SQL on one connection and holds the result, the log and the transaction state. No DOM. */
import { explorerSqlStrings as S } from "@kedalion/strings";
import type { SqlClient, SqlColumn, SqlConnection, SqlLine, SqlStatus } from "./client";
import type { SqlSettings } from "./format";

const MAX_ROWS = 100_000;
const PROGRESS_EVERY = 10_000;
const MAX_LINES = 500;
/** These codes show a connection banner, not a log line. */
const BANNER_CODES = ["dbLogin", "dbUnreachable", "dbNotFound"];

export type Tone = "info" | "ok" | "warn" | "err";
export interface LogLine {
  text: string;
  tone: Tone;
}
export interface Transaction extends SqlStatus {
  /** When the pending transaction started, in the clock of `now`. */
  since?: number;
}

export interface RunnerState {
  connection?: SqlConnection;
  /** A connection left with a pending transaction. */
  held?: SqlConnection;
  status?: Transaction;
  heldStatus?: Transaction;
  columns?: SqlColumn[];
  rows: unknown[][];
  truncated: boolean;
  /** Raised for every new result set. */
  result: number;
  /** The statement of the shown rows, for `insert`. */
  sql?: string;
  plan?: { text: string; rows: Record<string, unknown>[] };
  lines: LogLine[];
  running: boolean;
  explaining: boolean;
  error?: string;
}

export interface RunnerDeps {
  client: SqlClient;
  settings(): SqlSettings;
  onChange(): void;
  /** A run or a transaction step ended on this connection. */
  onSettled?(connection: string): void;
  now(): number;
}

export interface SqlRunner {
  state: RunnerState;
  setConnection(connection: SqlConnection | undefined): void;
  /** Runs in order and stops at the first error; only the last result set is shown. */
  run(statements: string[]): Promise<void>;
  explain(sql: string): Promise<void>;
  cancel(): void;
  commit(connection?: string): Promise<void>;
  rollback(connection?: string): Promise<void>;
  disconnect(): Promise<void>;
  refreshStatus(): Promise<void>;
  log(text: string, tone?: Tone): void;
  dispose(): void;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createSqlRunner(deps: RunnerDeps): SqlRunner {
  const { client, now } = deps;
  const state: RunnerState = { rows: [], truncated: false, result: 0, lines: [], running: false, explaining: false };
  /** A cancel or a connection change raises it, so late lines and replies are dropped. */
  let token = 0;
  let current: { connection: string; runId: string; abort: AbortController; count: number } | undefined;
  let dead = false;

  const changed = () => void (dead || deps.onChange());

  function log(text: string, tone: Tone = "info"): void {
    state.lines = [...state.lines.slice(1 - MAX_LINES), { text, tone }];
    changed();
  }

  function fail(error: unknown): void {
    const code = (error as { code?: string } | undefined)?.code;
    if (code && BANNER_CODES.includes(code)) state.error = messageOf(error);
    else log(messageOf(error), "err");
    changed();
  }

  async function statusOf(id: string): Promise<Transaction | undefined> {
    const status = await client.status(id).catch(() => undefined);
    return status && { ...status, since: status.pending ? now() - (status.pendingAgeMs ?? 0) : undefined };
  }

  async function refreshStatus(): Promise<void> {
    const { connection, held } = state;
    const [status, heldStatus] = await Promise.all([connection && statusOf(connection.id), held && statusOf(held.id)]);
    if (state.connection !== connection || state.held !== held) return;
    state.status = status;
    state.heldStatus = heldStatus;
    if (held && heldStatus && !heldStatus.pending) state.held = state.heldStatus = undefined;
    changed();
  }

  async function settled(id: string): Promise<void> {
    await refreshStatus();
    deps.onSettled?.(id);
  }

  /** Stops the running statement on the server and drops its stream. */
  function stop(): number | undefined {
    const running = current;
    if (!running) return undefined;
    current = undefined;
    token++;
    state.running = false;
    const cancelled = client.cancel(running.connection, running.runId).catch(() => {});
    running.abort.abort();
    void cancelled.then(() => settled(running.connection));
    return running.count;
  }

  function cancel(): void {
    const count = stop();
    if (count !== undefined) log(S.cancelled(count), "warn");
  }

  function clear(): void {
    token++;
    state.columns = state.plan = state.error = state.sql = undefined;
    state.rows = [];
    state.truncated = state.explaining = false;
    state.result++;
  }

  async function run(statements: string[]): Promise<void> {
    const connection = state.connection;
    if (!connection || state.running || state.explaining || !statements.length) return;
    const id = connection.id;
    const mine = ++token;
    const stale = () => mine !== token;
    state.running = true;
    state.plan = state.error = undefined;
    changed();
    for (const [i, sql] of statements.entries()) {
      const last = i === statements.length - 1;
      const { maxRows, queryTimeout } = deps.settings();
      const running = (current = { connection: id, runId: crypto.randomUUID(), abort: new AbortController(), count: 0 });
      let rowsResult = false;
      let failed = false;
      let timedOut = false;
      const timer =
        queryTimeout > 0
          ? setTimeout(() => {
              timedOut = true;
              void client.cancel(id, running.runId).catch(() => {});
              running.abort.abort();
            }, queryTimeout * 1000)
          : undefined;

      const onLine = (line: SqlLine) => {
        if (stale()) return;
        if (Array.isArray(line)) {
          running.count++;
          if (last && state.rows.length < MAX_ROWS) state.rows.push(line);
          if (running.count % PROGRESS_EVERY === 0) log(S.received(running.count));
        } else if ("$columns" in line) {
          rowsResult = true;
          if (!last) return;
          state.columns = line.$columns;
          state.rows = [];
          state.truncated = false;
          state.sql = sql;
          state.result++;
          changed();
        } else if ("$truncated" in line) {
          if (last) state.truncated = true;
        } else if ("$log" in line) {
          if (line.kind === "error") {
            failed = true;
            log(line.$log, "err");
          } else if (last || !rowsResult) log(line.$log, "ok");
        }
      };

      log(S.start(sql.trim()));
      try {
        await client.run({ connection: id, sql, runId: running.runId, maxRows }, onLine, running.abort.signal);
      } catch (error) {
        if (stale()) return;
        failed = true;
        if (!timedOut) fail(error);
      } finally {
        clearTimeout(timer);
      }
      if (stale()) return;
      if (timedOut) log(S.timeout(queryTimeout), "warn");
      if (timedOut || failed) break;
      if (!last && rowsResult) log(S.executed, "ok");
      else if (last && !rowsResult) {
        state.columns = state.sql = undefined;
        state.rows = [];
        state.truncated = false;
        state.result++;
      } else if (last && state.truncated) log(S.truncated(state.rows.length), "warn");
    }
    current = undefined;
    state.running = false;
    changed();
    await settled(id);
  }

  async function explain(sql: string): Promise<void> {
    const connection = state.connection;
    if (!connection || state.running || state.explaining || !sql.trim()) return;
    const mine = ++token;
    const { queryTimeout } = deps.settings();
    state.explaining = true;
    state.error = undefined;
    log(S.explaining);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const call = client.explain(connection.id, sql);
      const limit = new Promise<never>((_, reject) => {
        if (queryTimeout > 0) timer = setTimeout(() => reject(new Error(S.timeout(queryTimeout))), queryTimeout * 1000);
      });
      const reply = await Promise.race([call, limit]);
      if (mine !== token) return;
      state.plan = { text: reply.text, rows: reply.plan };
      log(S.explained(reply.plan.length), "ok");
    } catch (error) {
      if (mine === token) fail(error);
    } finally {
      clearTimeout(timer);
      if (mine === token) {
        state.explaining = false;
        changed();
      }
    }
  }

  async function finish(step: "commit" | "rollback", id = state.connection?.id): Promise<void> {
    if (!id) return;
    state.error = undefined;
    try {
      log((await client[step](id)).log, "ok");
    } catch (error) {
      fail(error);
    }
    await settled(id);
  }

  return {
    state,
    run,
    explain,
    cancel,
    log,
    refreshStatus,
    commit: (id) => finish("commit", id),
    rollback: (id) => finish("rollback", id),
    async disconnect() {
      const id = state.connection?.id;
      if (!id) return;
      cancel();
      try {
        log((await client.disconnect(id)).log, "ok");
      } catch (error) {
        fail(error);
      }
      await settled(id);
    },
    setConnection(connection) {
      const old = state.connection;
      if (old?.id === connection?.id) {
        state.connection = connection;
        return;
      }
      stop();
      if (old && state.status?.pending) {
        state.held = old;
        state.heldStatus = state.status;
      }
      if (connection && state.held?.id === connection.id) state.held = state.heldStatus = undefined;
      clear();
      state.status = undefined;
      state.connection = connection;
      changed();
      void refreshStatus();
    },
    dispose() {
      dead = true;
      stop();
    },
  };
}
