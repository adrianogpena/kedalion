import type { Connect, DbConnection, DbCreds, ExecResult } from "../src/driver";
import { statementKind } from "../src/prepare";

export const oraError = (num: number, text: string, offset?: number): Error =>
  Object.assign(new Error(`ORA-${String(num).padStart(5, "0")}: ${text}`), { errorNum: num, offset });

const result = (rows: unknown[][] = [], rowsAffected = 0): ExecResult => ({
  columns: rows.length ? [{ name: "C", type: "number", timestamp: false }] : [],
  rows,
  rowsAffected,
  truncated: false,
});

interface Gate {
  promise: Promise<void>;
  resolve(): void;
  reject(e: Error): void;
}

/**
 * Fake `DbConnection` modelling the assumed Oracle behaviour: inside `SET TRANSACTION READ ONLY` DML, DDL and
 * `FOR UPDATE` are refused; a function called by a SELECT can commit (`autonomous_fn(`) or change session state
 * (`set_state(`) that survives the ROLLBACK.
 */
export class FakeConnection implements DbConnection {
  /** Everything sent, in order: statements as text, plus PING, COMMIT, ROLLBACK, CLOSE. */
  log: string[] = [];
  pending = false;
  readOnly = false;
  closed = false;
  dead = false;
  sessionState: string[] = [];
  autonomousCommits = 0;
  breaks = 0;
  failNext: Error | null = null;
  rows: unknown[][] = [[1]];
  /** Rows for a query, by statement text; undefined falls back to `rows`. */
  respond: ((sql: string) => unknown[][] | undefined) | null = null;
  private gate: Gate | null = null;
  private active: Gate | null = null;

  /** The next execute waits until the returned function is called. */
  holdNext(): () => void {
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.gate = { promise, resolve, reject };
    return resolve;
  }

  async execute(sql: string): Promise<ExecResult> {
    this.log.push(sql);
    if (this.closed || this.dead) throw oraError(3113, "end-of-file on communication channel");
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
    if (this.gate) {
      this.active = this.gate;
      this.gate = null;
      await this.active.promise;
      this.active = null;
    }
    if (/^SET TRANSACTION READ ONLY/i.test(sql)) {
      this.readOnly = true;
      return result();
    }
    const kind = statementKind(sql);
    if (this.readOnly && (kind !== "query" || /\bfor\s+update\b/i.test(sql))) {
      throw oraError(1456, "may not perform insert/delete/update operation inside a READ ONLY transaction");
    }
    if (kind === "dml" || kind === "other") {
      this.pending = true;
      return result([], 1);
    }
    if (kind === "ddl") {
      this.pending = false;
      return result();
    }
    if (kind === "end") {
      this.pending = false;
      return result();
    }
    if (/autonomous_fn\(/i.test(sql)) this.autonomousCommits++;
    if (/set_state\(/i.test(sql)) this.sessionState.push("changed");
    return result(this.respond?.(sql) ?? this.rows);
  }

  async queryStream(sql: string) {
    await this.execute(sql);
    const rows = this.rows;
    return {
      columns: [{ name: "C", type: "number" as const, timestamp: false }],
      rows: (async function* () {
        yield* rows;
      })(),
    };
  }

  async break(): Promise<void> {
    this.breaks++;
    this.active?.reject(oraError(1013, "user requested cancel of current operation"));
  }

  async ping(): Promise<void> {
    this.log.push("PING");
    if (this.closed || this.dead) throw oraError(3113, "end-of-file on communication channel");
  }

  async commit(): Promise<void> {
    this.log.push("COMMIT");
    this.pending = false;
  }

  async rollback(): Promise<void> {
    this.log.push("ROLLBACK");
    this.pending = false;
    this.readOnly = false;
  }

  async close(): Promise<void> {
    this.log.push("CLOSE");
    this.pending = false;
    this.closed = true;
  }
}

export interface FakeDriver {
  connect: Connect;
  conns: FakeConnection[];
  creds: DbCreds[];
  /** Connections not yet closed. */
  open(): FakeConnection[];
  failConnect: Error | null;
  respond: ((sql: string) => unknown[][] | undefined) | null;
}

export function createFakeDriver(): FakeDriver {
  const d: FakeDriver = {
    conns: [],
    creds: [],
    failConnect: null,
    respond: null,
    open: () => d.conns.filter((c) => !c.closed),
    connect: async (creds) => {
      if (d.failConnect) throw d.failConnect;
      d.creds.push(creds);
      const c = new FakeConnection();
      c.respond = (sql) => d.respond?.(sql);
      d.conns.push(c);
      return c;
    },
  };
  return d;
}
