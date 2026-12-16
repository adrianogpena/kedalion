import { randomBytes } from "node:crypto";
import { AppError } from "@kedalion/contract";
import type {
  DataConnection,
  DataEnvironment,
  DataProjectDefault,
  DataStore,
  DataVariable,
  HttpLogRow,
  SqlLogRow,
} from "@kedalion/contract/data-store";
import type { Db, ModuleContext } from "@kedalion/core";
import { dataHooks, type DataHooks } from "./hooks";
import { defaultHosts, urlHostAllowed, validateHosts, baseUrlHost } from "./hosts";
import { parseOracleUrl } from "./oracle-url";

export const MAX_RECORDS = 100;
export const MAX_VARIABLES = 200;
export const MAX_SECRET = 8192;
export const LOG_RING = 500;

const invalid = (code: string, message: string) => new AppError("invalid", code, message);
export const recordNotFound = () => new AppError("notfound", "recordNotFound", "Record not found.");
const tooMany = () => invalid("tooManyRecords", "The limit of 100 was reached.");
export const badRequest = () => invalid("badRequest", "Invalid request.");
const secretsUnavailable = () => new AppError("internal", "secretsUnavailable", "The secret store is not available.");
const secretUnreadable = () => new AppError("internal", "secretUnreadable", "A stored secret could not be decrypted.");

type Vault = ModuleContext["vault"];

export interface ConnectionInput {
  id?: string;
  name: string;
  url: string;
  user: string;
  password?: string;
  readOnlyAccount?: boolean;
}

export interface VariableInput {
  name: string;
  from?: string;
  value?: string;
  secret?: boolean;
  enabled?: boolean;
}

export interface EnvironmentInput {
  id?: string;
  name: string;
  hosts?: string[];
  vars: VariableInput[];
}

export interface ConnectionView {
  id: string;
  name: string;
  url: string;
  user: string;
  readOnlyAccount: boolean;
  password: { set: boolean };
  isDefault: boolean;
}

export interface VariableView extends DataVariable {
  set?: boolean;
}

export interface EnvironmentView {
  id: string;
  name: string;
  hosts: string[];
  vars: VariableView[];
}

export interface DefaultInput {
  projectId: string;
  connection?: string | null;
  environment?: string | null;
  kubeContext?: string | null;
  kubeNamespace?: string | null;
}

export interface DefaultEntry {
  projectId: string;
  name: string;
  path: string;
  connection: string | null;
  environment: string | null;
  kubeContext: string | null;
  kubeNamespace: string | null;
}

export type TestResult = { ok: true; message: string } | { ok: false; code: string; message: string };

export type LogKind = "sql" | "http";
export type LogSource = "ui" | "mcp";
export type SqlLogEntry = SqlLogRow & { id: number };
export type HttpLogEntry = HttpLogRow & { id: number };

/** The store the `data` module serves plus what its routes need. */
export interface DataAdmin extends DataStore {
  connectionViews(): ConnectionView[];
  saveConnection(input: ConnectionInput): Promise<ConnectionView>;
  deleteConnection(id: string): Promise<void>;
  /** Marks one connection as the default, or none with null. */
  setDefaultConnection(id: string | null): void;
  environmentViews(): Promise<EnvironmentView[]>;
  saveEnvironment(input: EnvironmentInput): Promise<EnvironmentView>;
  deleteEnvironment(id: string): Promise<void>;
  testEnvironment(id: string): Promise<TestResult>;
  defaultEntries(projects: { id: string; name: string; path: string }[]): DefaultEntry[];
  saveDefault(input: DefaultInput, projects: { id: string }[]): void;
  logList(kind: LogKind, source: LogSource): (SqlLogEntry | HttpLogEntry)[];
  logFilter(kind: LogKind, source: LogSource, f: { text?: string; connectionId?: string; environment?: string }): (SqlLogEntry | HttpLogEntry)[];
  logDelete(kind: LogKind, ids: number[]): number;
  logClear(kind: LogKind, source?: LogSource): number;
  vaultAvailable(): Promise<boolean>;
}

export interface DataStoreOptions {
  db: Db;
  vault: Vault;
  randomId?: () => string;
  hooks?: DataHooks;
}

interface ConnRow {
  id: string;
  name: string;
  url: string;
  user: string;
  read_only_account: number;
  password_ref: string | null;
  is_default: number;
}

const connFrom = (r: ConnRow): DataConnection => ({
  id: r.id,
  name: r.name,
  url: r.url,
  user: r.user,
  readOnlyAccount: r.read_only_account === 1,
  password: r.password_ref ? { ref: r.password_ref } : null,
  isDefault: r.is_default === 1,
});

export const passwordRef = (id: string) => `dbConnections:${id}:password`;
export const secretRef = (envId: string, name: string) => `environments:${envId}:${name}`;

const VAR_NAME = /^[A-Za-z_][\w.-]{0,99}$/;
const KUBE_CONTEXT = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,199}$/;
const KUBE_NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

const cut = (s: string) => (s.length > 60 ? `${s.slice(0, 60)}...` : s);

export function createDataStore(opts: DataStoreOptions): DataAdmin {
  const { db, vault } = opts;
  const hooks = opts.hooks ?? dataHooks;
  const randomId = opts.randomId ?? (() => randomBytes(6).toString("hex"));

  async function vget(ref: string): Promise<string | undefined> {
    try {
      const v = await vault.get(ref);
      return v === "" ? undefined : v;
    } catch {
      throw secretUnreadable();
    }
  }
  async function vset(ref: string, value: string): Promise<void> {
    try {
      await vault.set(ref, value);
    } catch {
      throw secretsUnavailable();
    }
  }
  async function vremove(ref: string): Promise<void> {
    try {
      await vault.remove(ref);
    } catch {
      throw secretsUnavailable();
    }
  }

  // --- connections ---------------------------------------------------------------------------
  // Added after migration 1 without a migration of its own: the migration list is one ordered list for all modules, so
  // a new entry would shift the versions of databases that already ran the later ones.
  if (!db.all<{ name: string }>("pragma table_info(sql_connection)").some((c) => c.name === "is_default")) {
    db.exec("alter table sql_connection add column is_default integer not null default 0");
  }
  const connRows = () =>
    db.all<ConnRow>("select id, name, url, user, read_only_account, password_ref, is_default from sql_connection order by position, rowid");
  const connGet = (id: string) => {
    const r = db.get<ConnRow>("select id, name, url, user, read_only_account, password_ref, is_default from sql_connection where id = ?", [id]);
    return r ? connFrom(r) : undefined;
  };
  const connList = () => connRows().map(connFrom);
  const connView = (c: DataConnection): ConnectionView => ({
    id: c.id,
    name: c.name,
    url: c.url,
    user: c.user,
    readOnlyAccount: c.readOnlyAccount,
    password: { set: c.password !== null },
    isDefault: c.isDefault === true,
  });

  // --- environments --------------------------------------------------------------------------
  interface EnvRow {
    id: string;
    name: string;
    hosts: string;
  }
  interface VarRow {
    name: string;
    value: string;
    secret: number;
    enabled: number;
  }
  const envOf = (r: EnvRow): DataEnvironment => {
    let hosts: string[] = [];
    try {
      const parsed = JSON.parse(r.hosts) as unknown;
      if (Array.isArray(parsed)) hosts = parsed.filter((h): h is string => typeof h === "string");
    } catch {}
    const vars = db
      .all<VarRow>("select name, value, secret, enabled from rest_variable where environment_id = ? order by position", [r.id])
      .map((v) => ({ name: v.name, value: v.value, secret: v.secret === 1, enabled: v.enabled === 1 }));
    return { id: r.id, name: r.name, hosts, vars };
  };
  const envGet = (id: string) => {
    const r = db.get<EnvRow>("select id, name, hosts from rest_environment where id = ?", [id]);
    return r ? envOf(r) : undefined;
  };
  const envList = () => db.all<EnvRow>("select id, name, hosts from rest_environment order by position, rowid").map(envOf);

  const nameKey = (s: string) => s.toLowerCase();

  const store: DataAdmin = {
    connections: {
      get: connGet,
      getByName(name) {
        const k = nameKey(name.trim());
        return connList().find((c) => nameKey(c.name) === k);
      },
      list: connList,
      getDefault: () => connList().find((c) => c.isDefault === true),
      async resolvePassword(id) {
        const c = connGet(id);
        if (!c?.password) return undefined;
        return vget(c.password.ref);
      },
    },
    environments: {
      get: envGet,
      getByName(name) {
        const k = nameKey(name.trim());
        return envList().find((e) => nameKey(e.name) === k);
      },
      list: envList,
      async resolveSecret(envId, name) {
        const env = envGet(envId);
        const v = env?.vars.find((x) => x.name === name && x.secret);
        if (!v) return undefined;
        return vget(secretRef(envId, name));
      },
    },
    sqlLog: {
      append(row) {
        const r = db.run(
          "insert into sql_log (source, caller, write, connection_id, sql, at, ms, rows, error) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [row.source, row.caller, row.write ? 1 : 0, row.connectionId, row.sql, row.at, row.ms, row.rows, row.error],
        );
        trim("sql_log", row.source, row.write);
        return r.lastInsertRowid;
      },
    },
    httpLog: {
      append(row) {
        const r = db.run(
          "insert into http_log (source, caller, write, environment, method, url, status, ms, req_size, res_size, error, at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [row.source, row.caller, row.write ? 1 : 0, row.environment, row.method, row.url, row.status, row.ms, row.reqSize, row.resSize, row.error, row.at],
        );
        trim("http_log", row.source, row.write);
        return r.lastInsertRowid;
      },
    },
    defaults: {
      forProject(projectId) {
        const r = db.get<{ connection_id: string | null; environment_id: string | null; kube_context: string | null; kube_namespace: string | null }>(
          "select connection_id, environment_id, kube_context, kube_namespace from data_project_default where project_id = ?",
          [projectId],
        );
        if (!r) return undefined;
        const out: DataProjectDefault = {
          connectionId: r.connection_id,
          environmentId: r.environment_id,
          kubeContext: r.kube_context,
          kubeNamespace: r.kube_namespace,
        };
        return out;
      },
    },

    connectionViews: () => connList().map(connView),

    setDefaultConnection(id) {
      if (id !== null && !connGet(id)) throw recordNotFound();
      db.transaction(() => {
        db.run("update sql_connection set is_default = 0 where is_default = 1");
        if (id !== null) db.run("update sql_connection set is_default = 1 where id = ?", [id]);
      });
    },

    async saveConnection(input) {
      const existing = input.id === undefined ? undefined : connGet(input.id);
      if (input.id !== undefined && !existing) throw recordNotFound();
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (name.length < 1 || name.length > 80) throw invalid("dbBadName", "The name must have 1 to 80 characters.");
      const url = typeof input.url === "string" ? input.url.trim() : "";
      parseOracleUrl(url);
      const user = typeof input.user === "string" ? input.user.trim() : "";
      if (!/^\S{1,128}$/.test(user)) throw invalid("dbBadUser", "The user must have 1 to 128 characters, without spaces.");
      if (input.password !== undefined && input.password.length > 1024) {
        throw invalid("dbBadPassword", "The password may have at most 1024 characters.");
      }
      const key = nameKey(name);
      if (connList().some((c) => c.id !== existing?.id && nameKey(c.name) === key)) {
        throw invalid("duplicateName", "Another record already has this name.");
      }
      if (!existing && connRows().length >= MAX_RECORDS) throw tooMany();
      const urlUserChanged = !!existing && (existing.url !== url || existing.user !== user);
      if (existing && urlUserChanged && hooks.hasPending(existing.id)) {
        throw invalid("dbPending", "Commit or roll back the pending transaction of this connection first.");
      }
      if (urlUserChanged && existing?.password && input.password === undefined) {
        throw invalid("passwordRequired", "Enter the password again after changing the URL or user.");
      }
      const id = existing?.id ?? randomId();
      let ref: string | null = existing?.password?.ref ?? null;
      if (input.password !== undefined) {
        if (input.password === "") {
          if (ref) await vremove(ref);
          ref = null;
        } else {
          ref = passwordRef(id);
          await vset(ref, input.password);
        }
      }
      const readOnly = input.readOnlyAccount === undefined ? (existing?.readOnlyAccount ?? false) : input.readOnlyAccount;
      if (existing) {
        db.run("update sql_connection set name = ?, url = ?, user = ?, read_only_account = ?, password_ref = ? where id = ?", [
          name,
          url,
          user,
          readOnly ? 1 : 0,
          ref,
          id,
        ]);
        if (urlUserChanged || input.password !== undefined) hooks.closeSessions(id, "changed");
      } else {
        const position = (db.get<{ m: number | null }>("select max(position) as m from sql_connection")?.m ?? -1) + 1;
        db.run(
          "insert into sql_connection (id, name, url, user, read_only_account, password_ref, position) values (?, ?, ?, ?, ?, ?, ?)",
          [id, name, url, user, readOnly ? 1 : 0, ref, position],
        );
      }
      return connView(connGet(id)!);
    },

    async deleteConnection(id) {
      const c = connGet(id);
      if (!c) throw recordNotFound();
      if (hooks.hasPending(id)) {
        throw invalid("dbPending", "Commit or roll back the pending transaction of this connection first.");
      }
      if (c.password) await vremove(c.password.ref);
      hooks.closeSessions(id, "deleted");
      db.transaction(() => {
        db.run("delete from sql_connection where id = ?", [id]);
        db.run("update data_project_default set connection_id = null where connection_id = ?", [id]);
        dropEmptyDefaults();
      });
    },

    async environmentViews() {
      const out: EnvironmentView[] = [];
      for (const e of envList()) out.push(await envView(e));
      return out;
    },

    async saveEnvironment(input) {
      const existing = input.id === undefined ? undefined : envGet(input.id);
      if (input.id !== undefined && !existing) throw recordNotFound();
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (name.length < 1 || name.length > 80 || name.startsWith("$")) {
        throw invalid("badEnvironmentName", "The name must have 1 to 80 characters.");
      }
      const vars = Array.isArray(input.vars) ? input.vars : [];
      if (vars.length > MAX_VARIABLES) throw invalid("tooManyVariables", "An environment may have at most 200 variables.");
      const seen = new Set<string>();
      for (const v of vars) {
        if (typeof v.name !== "string" || !VAR_NAME.test(v.name)) {
          throw invalid("badVariableName", "A variable name may have letters, digits, _ . and -, and starts with a letter or _.");
        }
        if (seen.has(v.name)) throw invalid("duplicateVariable", "Two variables have the same name.");
        seen.add(v.name);
        if (v.value !== undefined && v.value.length > MAX_SECRET) {
          throw invalid("badVariableValue", "A variable value may have at most 8192 characters.");
        }
      }
      const key = nameKey(name);
      if (envList().some((e) => e.id !== existing?.id && nameKey(e.name) === key)) {
        throw invalid("duplicateName", "Another record already has this name.");
      }
      if (!existing && envList().length >= MAX_RECORDS) throw tooMany();
      let hosts: string[];
      if (input.hosts !== undefined) hosts = validateHosts(input.hosts);
      else if (existing) hosts = existing.hosts;
      else hosts = defaultHosts(vars.map((v) => ({ name: v.name, value: v.value ?? "", secret: v.secret === true })));

      const id = existing?.id ?? randomId();
      const before = new Map((existing?.vars ?? []).filter((v) => v.secret).map((v) => [v.name, v] as const));
      const after = new Map<string, string>();
      for (const v of vars) {
        if (v.secret !== true) continue;
        let value: string | undefined;
        if (v.value !== undefined) value = v.value === "" ? undefined : v.value;
        else {
          const prev = v.from ?? v.name;
          if (before.has(prev)) value = await vget(secretRef(id, prev));
        }
        if (value !== undefined) after.set(v.name, value);
      }
      for (const [n, value] of after) await vset(secretRef(id, n), value);
      for (const n of before.keys()) if (!after.has(n)) await vremove(secretRef(id, n));

      db.transaction(() => {
        if (existing) {
          db.run("update rest_environment set name = ?, hosts = ? where id = ?", [name, JSON.stringify(hosts), id]);
          db.run("delete from rest_variable where environment_id = ?", [id]);
        } else {
          const position = (db.get<{ m: number | null }>("select max(position) as m from rest_environment")?.m ?? -1) + 1;
          db.run("insert into rest_environment (id, name, hosts, position) values (?, ?, ?, ?)", [id, name, JSON.stringify(hosts), position]);
        }
        vars.forEach((v, i) => {
          db.run("insert into rest_variable (environment_id, name, value, secret, enabled, position) values (?, ?, ?, ?, ?, ?)", [
            id,
            v.name,
            v.secret === true ? "" : (v.value ?? ""),
            v.secret === true ? 1 : 0,
            v.enabled === false ? 0 : 1,
            i,
          ]);
        });
      });
      return envView(envGet(id)!);
    },

    async deleteEnvironment(id) {
      const e = envGet(id);
      if (!e) throw recordNotFound();
      for (const v of e.vars) if (v.secret) await vremove(secretRef(id, v.name));
      db.transaction(() => {
        db.run("delete from rest_variable where environment_id = ?", [id]);
        db.run("delete from rest_environment where id = ?", [id]);
        db.run("update data_project_default set environment_id = null where environment_id = ?", [id]);
        dropEmptyDefaults();
      });
    },

    async testEnvironment(id) {
      const e = envGet(id);
      if (!e) throw recordNotFound();
      const missing: string[] = [];
      for (const v of e.vars) {
        if (v.secret && v.enabled && (await vget(secretRef(id, v.name))) === undefined) missing.push(v.name);
      }
      if (missing.length) return { ok: false, code: "secretsNotSet", message: `Not set: ${missing.join(", ")}.` };
      const base = baseUrlHost(e.vars.filter((v) => v.enabled));
      if (base) {
        const baseVar = e.vars.find((v) => v.enabled && !v.secret && ["baseUrl", "base_url", "url", "host"].includes(v.name) && baseUrlHost([v]) === base);
        if (baseVar && !urlHostAllowed(e.hosts, baseVar.value.trim())) {
          return { ok: false, code: "hostNotListed", message: `Host ${base} is not in the list.` };
        }
      }
      return { ok: true, message: "OK." };
    },

    defaultEntries(projects) {
      return projects.map((p) => {
        const d = store.defaults.forProject(p.id);
        return {
          projectId: p.id,
          name: p.name,
          path: p.path,
          connection: d?.connectionId ?? null,
          environment: d?.environmentId ?? null,
          kubeContext: d?.kubeContext ?? null,
          kubeNamespace: d?.kubeNamespace ?? null,
        };
      });
    },

    saveDefault(input, projects) {
      const project = projects.find((p) => p.id === input.projectId);
      if (!project) throw recordNotFound();
      const connection = input.connection ?? null;
      const environment = input.environment ?? null;
      const kubeContext = input.kubeContext ?? null;
      const kubeNamespace = input.kubeNamespace ?? null;
      if (connection !== null && !connGet(connection)) throw recordNotFound();
      if (environment !== null && !envGet(environment)) throw recordNotFound();
      if (kubeContext !== null && !KUBE_CONTEXT.test(kubeContext)) throw invalid("badRequest", `Invalid context: ${cut(kubeContext)}`);
      if (kubeNamespace !== null && !KUBE_NAMESPACE.test(kubeNamespace)) throw invalid("badRequest", `Invalid namespace: ${cut(kubeNamespace)}`);
      if (kubeNamespace !== null && kubeContext === null) throw badRequest();
      db.transaction(() => {
        const ids = projects.map((p) => p.id);
        const rows = db.all<{ project_id: string }>("select project_id from data_project_default");
        for (const r of rows) if (!ids.includes(r.project_id)) db.run("delete from data_project_default where project_id = ?", [r.project_id]);
        if (connection === null && environment === null && kubeContext === null && kubeNamespace === null) {
          db.run("delete from data_project_default where project_id = ?", [project.id]);
        } else {
          db.run(
            "insert or replace into data_project_default (project_id, connection_id, environment_id, kube_context, kube_namespace) values (?, ?, ?, ?, ?)",
            [project.id, connection, environment, kubeContext, kubeNamespace],
          );
        }
      });
    },

    logList(kind, source) {
      return kind === "sql" ? sqlRows(source) : httpRows(source);
    },

    logFilter(kind, source, f) {
      const text = f.text?.trim().toLowerCase() ?? "";
      if (kind === "sql") {
        return sqlRows(source).filter(
          (r) =>
            (f.connectionId === undefined || r.connectionId === f.connectionId) &&
            (text === "" || [r.sql, r.error ?? ""].some((s) => s.toLowerCase().includes(text))),
        );
      }
      return httpRows(source).filter(
        (r) =>
          (f.environment === undefined || r.environment === f.environment) &&
          (text === "" || [r.url, r.method, r.error ?? ""].some((s) => s.toLowerCase().includes(text))),
      );
    },

    logDelete(kind, ids) {
      const table = kind === "sql" ? "sql_log" : "http_log";
      let n = 0;
      db.transaction(() => {
        for (const id of ids) n += db.run(`delete from ${table} where id = ?`, [id]).changes;
      });
      return n;
    },

    logClear(kind, source) {
      const table = kind === "sql" ? "sql_log" : "http_log";
      return source === undefined ? db.run(`delete from ${table}`).changes : db.run(`delete from ${table} where source = ?`, [source]).changes;
    },

    async vaultAvailable() {
      const v = vault as { available?: () => boolean | Promise<boolean>; get(key: string): unknown };
      try {
        if (typeof v.available === "function") return Boolean(await v.available());
        await v.get("kedalion:probe");
        return true;
      } catch {
        return false;
      }
    },
  };

  function dropEmptyDefaults() {
    db.run(
      "delete from data_project_default where connection_id is null and environment_id is null and kube_context is null and kube_namespace is null",
    );
  }

  function trim(table: "sql_log" | "http_log", source: string, write: boolean) {
    const w = write ? 1 : 0;
    db.run(
      `delete from ${table} where source = ? and write = ? and id not in (select id from ${table} where source = ? and write = ? order by id desc limit ${LOG_RING})`,
      [source, w, source, w],
    );
  }

  async function envView(e: DataEnvironment): Promise<EnvironmentView> {
    const vars: VariableView[] = [];
    for (const v of e.vars) {
      if (v.secret) vars.push({ ...v, value: "", set: (await vget(secretRef(e.id, v.name))) !== undefined });
      else vars.push({ ...v });
    }
    return { id: e.id, name: e.name, hosts: e.hosts, vars };
  }

  function sqlRows(source: LogSource): SqlLogEntry[] {
    return db
      .all<{ id: number; source: LogSource; caller: string; write: number; connection_id: string; sql: string; at: number; ms: number; rows: number | null; error: string | null }>(
        "select id, source, caller, write, connection_id, sql, at, ms, rows, error from sql_log where source = ? order by id desc limit 1000",
        [source],
      )
      .map((r) => ({ id: r.id, source: r.source, caller: r.caller, write: r.write === 1, connectionId: r.connection_id, sql: r.sql, at: r.at, ms: r.ms, rows: r.rows, error: r.error }));
  }

  function httpRows(source: LogSource): HttpLogEntry[] {
    return db
      .all<{ id: number; source: LogSource; caller: string; write: number; environment: string; method: string; url: string; status: number; ms: number; req_size: number; res_size: number; error: string | null; at: number }>(
        "select id, source, caller, write, environment, method, url, status, ms, req_size, res_size, error, at from http_log where source = ? order by id desc limit 1000",
        [source],
      )
      .map((r) => ({ id: r.id, source: r.source, caller: r.caller, write: r.write === 1, environment: r.environment, method: r.method, url: r.url, status: r.status, ms: r.ms, reqSize: r.req_size, resSize: r.res_size, error: r.error, at: r.at }));
  }

  return store;
}
