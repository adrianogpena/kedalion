/** The `data.sql.*` routes the runner calls, as client `ui`. Tests pass a fake. */
import { rpc, rpcStream } from "../../../ui/src/core/rpc";

export interface SqlConnection {
  id: string;
  name: string;
}
export interface SqlColumn {
  name: string;
  kind: "number" | "date" | "binary" | "text";
  timestamp?: boolean;
}
export type SqlLine =
  | { $run: string }
  | { $columns: SqlColumn[] }
  | { $log: string; kind: "info" | "error" }
  | { $truncated: true }
  | unknown[];
export interface SqlStatus {
  connected: boolean;
  pending: boolean;
  busy: boolean;
  pendingAgeMs: number | null;
}
export interface SqlRunInput {
  connection: string;
  sql: string;
  runId: string;
  maxRows?: number;
}

export interface SqlClient {
  connections(): Promise<SqlConnection[]>;
  /** Resolves without an error when `signal` aborts. */
  run(input: SqlRunInput, onLine: (line: SqlLine) => void, signal: AbortSignal): Promise<void>;
  cancel(connection: string, runId: string): Promise<unknown>;
  commit(connection: string): Promise<{ log: string }>;
  rollback(connection: string): Promise<{ log: string }>;
  disconnect(connection: string): Promise<{ log: string }>;
  status(connection: string): Promise<SqlStatus>;
  explain(connection: string, sql: string): Promise<{ plan: Record<string, unknown>[]; text: string }>;
}

const post = async <T>(name: string, input: object): Promise<T> => (await rpc(name, input as never)) as T;

export const sqlClient: SqlClient = {
  connections: async () => (await post<{ connections: SqlConnection[] }>("data.connections.list", {})).connections,
  run: (input, onLine, signal) => rpcStream("data.sql.run", input as never, (line) => onLine(line as SqlLine), signal),
  cancel: (connection, runId) => post("data.sql.cancel", { connection, runId }),
  commit: (connection) => post("data.sql.commit", { connection }),
  rollback: (connection) => post("data.sql.rollback", { connection }),
  disconnect: (connection) => post("data.sql.disconnect", { connection }),
  status: (connection) => post("data.sql.status", { connection }),
  explain: (connection, sql) => post("data.sql.explain", { connection, sql }),
};
