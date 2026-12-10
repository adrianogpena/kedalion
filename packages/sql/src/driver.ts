import oracledb, { type FetchMetadata, type FetchTypeResult } from "oracledb";

export type ColumnType = "number" | "date" | "binary" | "text";

export interface ColumnMeta {
  name: string;
  type: ColumnType;
  /** True for TIMESTAMP columns. */
  timestamp: boolean;
}

export interface ExecResult {
  columns: ColumnMeta[];
  rows: unknown[][];
  rowsAffected: number;
  /** True when the statement had more rows than `maxRows` (the probe row). */
  truncated: boolean;
}

export interface ExecOpts {
  maxRows?: number;
  signal?: AbortSignal;
  /** Positional bind values. */
  binds?: unknown[];
}

export interface RowStream {
  columns: ColumnMeta[];
  rows: AsyncIterable<unknown[]>;
}

/** The seam between the session manager and the driver; tests use `FakeConnection`. */
export interface DbConnection {
  execute(sql: string, binds?: unknown[], opts?: ExecOpts): Promise<ExecResult>;
  queryStream(sql: string, binds?: unknown[], opts?: ExecOpts): Promise<RowStream>;
  /** Interrupts the running call (it fails with ORA-01013). */
  break(): Promise<void>;
  ping(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  close(): Promise<void>;
}

export interface DbCreds {
  connectString: string;
  user: string;
  password: string;
  /** Seconds per round trip; 0 = none. */
  callTimeout?: number;
}

export type Connect = (creds: DbCreds) => Promise<DbConnection>;

export function columnType(dbTypeName: string | undefined): ColumnType {
  switch (dbTypeName) {
    case "DB_TYPE_NUMBER":
    case "DB_TYPE_BINARY_FLOAT":
    case "DB_TYPE_BINARY_DOUBLE":
    case "DB_TYPE_BINARY_INTEGER":
      return "number";
    case "DB_TYPE_DATE":
    case "DB_TYPE_TIMESTAMP":
    case "DB_TYPE_TIMESTAMP_TZ":
    case "DB_TYPE_TIMESTAMP_LTZ":
      return "date";
    case "DB_TYPE_RAW":
    case "DB_TYPE_LONG_RAW":
    case "DB_TYPE_BLOB":
      return "binary";
    default:
      return "text";
  }
}

const pad = (n: number, len = 2) => String(n).padStart(len, "0");

function localIso(d: Date): string {
  const ms = d.getMilliseconds();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${ms ? `.${pad(ms, 3)}` : ""}`;
}

const binary = (v: Uint8Array | null) => (v == null ? null : `<binary ${v.length} bytes>`);

/** NUMBER as string (keeps precision), CLOB as string, dates as ISO text, binary as a size note. */
export function fetchTypeHandler(meta: FetchMetadata): FetchTypeResult | undefined {
  switch (meta.dbType.name) {
    case "DB_TYPE_NUMBER":
    case "DB_TYPE_CLOB":
    case "DB_TYPE_NCLOB":
      return { type: oracledb.STRING };
    case "DB_TYPE_DATE":
    case "DB_TYPE_TIMESTAMP":
      return { converter: (v: Date | null) => (v == null ? null : localIso(v)) };
    case "DB_TYPE_TIMESTAMP_TZ":
    case "DB_TYPE_TIMESTAMP_LTZ":
      return { converter: (v: Date | null) => (v == null ? null : v.toISOString()) };
    case "DB_TYPE_BLOB":
      return { type: oracledb.BUFFER, converter: binary };
    case "DB_TYPE_RAW":
    case "DB_TYPE_LONG_RAW":
      return { converter: binary };
    case "DB_TYPE_JSON":
      return { converter: (v: unknown) => (v == null ? null : JSON.stringify(v)) };
    default:
      return undefined;
  }
}

interface RawMeta {
  name: string;
  dbType?: { name?: string };
}

const toColumns = (meta: RawMeta[] | undefined): ColumnMeta[] =>
  (meta ?? []).map((m) => ({
    name: m.name,
    type: columnType(m.dbType?.name),
    timestamp: m.dbType?.name?.startsWith("DB_TYPE_TIMESTAMP") ?? false,
  }));

/** The oracledb thin adapter: plain connection, autoCommit off, `callTimeout` per round trip. */
export const connectOracle: Connect = async (c) => {
  const raw = await oracledb.getConnection({
    connectString: c.connectString,
    user: c.user,
    password: c.password,
    connectTimeout: 15,
  });
  if (c.callTimeout) raw.callTimeout = c.callTimeout * 1000;
  const opts = (o?: ExecOpts, extra: Record<string, unknown> = {}) => ({
    outFormat: oracledb.OUT_FORMAT_ARRAY,
    autoCommit: false,
    fetchTypeHandler,
    ...extra,
    ...(o?.maxRows ? { maxRows: o.maxRows + 1 } : {}),
  });
  return {
    async execute(sql, binds = [], o) {
      const r = await raw.execute(sql, binds, opts(o));
      const rows: unknown[][] = r.rows ?? [];
      const truncated = o?.maxRows !== undefined && rows.length > o.maxRows;
      return {
        columns: toColumns(r.metaData),
        rows: truncated ? rows.slice(0, o!.maxRows) : rows,
        rowsAffected: r.rowsAffected ?? 0,
        truncated,
      };
    },
    async queryStream(sql, binds = [], o) {
      const stream = raw.queryStream(sql, binds, opts(o));
      const columns = await new Promise<ColumnMeta[]>((resolve, reject) => {
        stream.once("metadata", (m: RawMeta[]) => resolve(toColumns(m)));
        stream.once("error", reject);
      });
      o?.signal?.addEventListener("abort", () => stream.destroy(), { once: true });
      return { columns, rows: stream as AsyncIterable<unknown[]> };
    },
    break: () => raw.break(),
    ping: () => raw.ping(),
    commit: () => raw.commit(),
    rollback: () => raw.rollback(),
    close: () => raw.close(),
  };
};
