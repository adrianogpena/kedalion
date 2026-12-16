/** Server-side records of the `data` module (the password is `{ref}`, never a value). */
export interface DataConnection {
  id: string;
  name: string;
  url: string;
  user: string;
  readOnlyAccount: boolean;
  password: { ref: string } | null;
  /** The connection a tool call uses when it names none; at most one. */
  isDefault?: boolean;
}

export interface DataVariable {
  name: string;
  /** Empty for secrets: the value is in the vault. */
  value: string;
  secret: boolean;
  enabled: boolean;
}

export interface DataEnvironment {
  id: string;
  name: string;
  hosts: string[];
  vars: DataVariable[];
}

export interface SqlLogRow {
  source: "ui" | "mcp";
  /** Launch id or `anonymous`; empty for `ui`. */
  caller: string;
  write: boolean;
  connectionId: string;
  sql: string;
  at: number;
  ms: number;
  /** Affected or streamed count; null when the statement failed. */
  rows: number | null;
  error: string | null;
}

export interface HttpLogRow {
  source: "ui" | "mcp";
  caller: string;
  write: boolean;
  /** Name of the environment used, empty for none. */
  environment: string;
  method: string;
  /** Secrets already masked. */
  url: string;
  /** 0 on failure. */
  status: number;
  ms: number;
  reqSize: number;
  resSize: number;
  error: string | null;
  at: number;
}

export interface DataProjectDefault {
  connectionId: string | null;
  environmentId: string | null;
  kubeContext: string | null;
  kubeNamespace: string | null;
}

/** What the `sql`, `http` and `mcp` services read from the `data` module, per call (no caching). */
export interface DataStore {
  connections: {
    get(id: string): DataConnection | undefined;
    /** Exact name, case-insensitive. */
    getByName(name: string): DataConnection | undefined;
    list(): DataConnection[];
    /** The connection marked as default, if any. */
    getDefault?(): DataConnection | undefined;
    /** The stored password; undefined when none is set. Throws `secretUnreadable` / `secretsUnavailable`. */
    resolvePassword(id: string): Promise<string | undefined>;
  };
  environments: {
    get(id: string): DataEnvironment | undefined;
    getByName(name: string): DataEnvironment | undefined;
    list(): DataEnvironment[];
    /** The stored value of a secret variable; undefined when not set. */
    resolveSecret(envId: string, name: string): Promise<string | undefined>;
  };
  /** Appends one row and trims the ring (500 per source and write flag). Returns the row id. */
  sqlLog: { append(row: SqlLogRow): number };
  httpLog: { append(row: HttpLogRow): number };
  defaults: { forProject(projectId: string): DataProjectDefault | undefined };
}

/** Served by `agents` (P2b): the working folder of a launch. */
export interface LaunchLookup {
  cwdOf(launchId: string): string | undefined;
  /** The title of the launched session, when it is known. */
  titleOf?(launchId: string): string | undefined;
}
