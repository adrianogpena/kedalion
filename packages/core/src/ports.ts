export interface Db {
  exec(sql: string): void;
  run(sql: string, params?: unknown[]): { changes: number; lastInsertRowid: number };
  get<T>(sql: string, params?: unknown[]): T | undefined;
  all<T>(sql: string, params?: unknown[]): T[];
  transaction<T>(fn: () => T): T;
  close(): void;
}

export interface Migration {
  owner: string;
  up(db: Db): void;
}

export interface VaultPort {
  get(key: string): string | undefined | Promise<string | undefined>;
  set(key: string, value: string): void | Promise<void>;
  remove(key: string): void | Promise<void>;
  available(): boolean | Promise<boolean>;
  values(): string[];
}

export interface ServeOptions {
  port: number;
  fetch(req: Request, server: unknown): Response | undefined | Promise<Response | undefined>;
  websocket?: unknown;
}

export interface ServerHandle {
  port: number;
  stop(): void;
}

export interface PlatformPort {
  paths: { appHome: string; downloads: string };
  /** Binds 127.0.0.1 only; port 0 picks a free port. A busy port rejects with `code: "EADDRINUSE"`. */
  serve(opts: ServeOptions): ServerHandle | Promise<ServerHandle>;
  json: {
    read<T>(file: string, accept?: (value: unknown) => value is T): T | undefined;
    write(file: string, value: unknown, opts?: { mode?: number }): void;
  };
  processAlive(pid: number): boolean;
  showError(title: string, message: string): void | Promise<void>;
  fileperms: { restrict(file: string): void };
  vault: VaultPort;
  endOfSession(handler: () => void): void;
}

export interface SwapResult {
  swapped: boolean;
  error?: string;
  /** Toast text when an invalid restore folder was skipped (not a start error). */
  notice?: string;
}

export interface StorePort {
  open(file: string): Db;
  userVersion(db: Db): number;
  migrate(db: Db, migrations: Migration[], opts: { beforePending: (oldVersion: number) => void }): void;
  backupBeforeMigration(db: Db, oldVersion: number): void;
  swapRestorePending(home: string): SwapResult;
}

/** Writes config.json (atomic, mode 0600); implemented by the store package. */
export interface ConfigWriter {
  write(file: string, value: unknown): void | Promise<void>;
}

export interface ToastInput {
  title?: string;
  body: string;
  path?: string;
  url?: string;
  scope?: string;
  launch?: string;
  force?: boolean;
}

/** OS services the core context needs: the browser and the toast. */
export interface DesktopPort {
  openExternal(url: string): void | Promise<void>;
  notify(view: string, toast: ToastInput): void;
}

export class DbUnreadable extends Error {
  override name = "DbUnreadable";
}

export class DbNewer extends Error {
  override name = "DbNewer";
}
