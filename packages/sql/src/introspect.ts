import { AppError } from "@kedalion/contract";
import type { ReadResult, SessionManager } from "./sessions";
import type { PlanRow } from "./format";

export const DICTIONARY_TIMEOUT_MS = 30_000;
export const SCHEMA_CACHE_MS = 60_000;
/** Introspection caps (data.md): columns and owners per read, `truncated` when more exist. */
export const MAX_COLUMNS = 200_000;
export const MAX_OWNERS = 5_000;
const MAX_TABLES = 500;
const OWNER_SHOWN = 15;
export const MAX_TABLE_NAMES = 10;

export const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const LIKE_ESCAPE = (s: string) => s.replace(/[\\%_]/g, "\\$&");
const CURRENT_SCHEMA = "sys_context('USERENV', 'CURRENT_SCHEMA')";

/** A dictionary read inside the read wrap with the 30 s limit and its error text. */
export async function dictionary(s: SessionManager, id: string, sql: string, signal?: AbortSignal, maxRows = MAX_OWNERS): Promise<ReadResult> {
  try {
    return await s.withRead(id, sql, { maxRows, signal, totalMs: DICTIONARY_TIMEOUT_MS });
  } catch (e) {
    if (e instanceof AppError && e.code === "timeout") throw new AppError("internal", "timeout", "The database did not answer in 30 s.");
    throw e;
  }
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function currentOwner(s: SessionManager, id: string, signal?: AbortSignal): Promise<string> {
  const r = await dictionary(s, id, `select ${CURRENT_SCHEMA} from dual`, signal, 1);
  return str(r.rows[0]?.[0]);
}

// ---- schema ----

export interface SchemaColumn {
  name: string;
  type: string;
  nullable: boolean;
}
export interface SchemaTable {
  name: string;
  kind: "table" | "view";
  columns: SchemaColumn[];
}
export interface SchemaResult {
  owner: string;
  /** Other owners (at most 15), `moreOwners` true when more exist. */
  owners: string[];
  moreOwners: boolean;
  /** Tables matching the filter, and all tables of the owner. */
  hits: number;
  total: number;
  /** At most `limit` tables, columns filled when asked. */
  tables: SchemaTable[];
  /** The column list (200,000) or the owner list (5,000) was cut by the server limit. */
  truncated: boolean;
}

export interface SchemaQuery {
  owner?: string;
  /** Alternatives; a table matches when any does. `*` makes an alternative a whole-name wildcard, else a substring. */
  filter?: string[];
  columns: boolean;
  limit: number;
  signal?: AbortSignal;
}

/** SQL condition on `column` for the filter alternatives (case-insensitive); empty filter gives `1 = 1`. */
export function filterCondition(column: string, filter: string[] | undefined): string {
  const alts = (filter ?? []).map((f) => f.trim()).filter(Boolean);
  if (alts.length === 0) return "1 = 1";
  return `(${alts
    .map((a) => {
      const like = a.includes("*") ? a.split("*").map(LIKE_ESCAPE).join("%") : `%${LIKE_ESCAPE(a)}%`;
      return `upper(${column}) like ${lit(like.toUpperCase())} escape '\\'`;
    })
    .join(" or ")})`;
}

const cache = new Map<string, { at: number; value: SchemaResult }>();
let clock: () => number = Date.now;

/** Drops the cached unfiltered schema of a connection (all owners), or of every connection. */
export function clearSchemaCache(connectionId?: string): void {
  for (const k of [...cache.keys()]) if (connectionId === undefined || k.startsWith(`${connectionId}\0`)) cache.delete(k);
}

/** Test seam for the 60 s cache. */
export function setSchemaClock(fn: () => number): void {
  clock = fn;
}

async function fetchSchema(s: SessionManager, id: string, owner: string | undefined, filter: string[] | undefined, columns: boolean, limit: number, signal?: AbortSignal): Promise<SchemaResult> {
  const resolved = owner ?? (await currentOwner(s, id, signal));
  const ownerLit = lit(resolved);
  const objects = `from all_objects where owner = ${ownerLit} and object_type in ('TABLE', 'VIEW') and object_name not like 'BIN$%'`;
  const counts = await dictionary(s, id, `select count(*), count(case when ${filterCondition("object_name", filter)} then 1 end) ${objects}`, signal, 1);
  const total = Number(counts.rows[0]?.[0] ?? 0);
  const hits = Number(counts.rows[0]?.[1] ?? 0);
  let owners: string[] = [];
  let moreOwners = false;
  let ownersTruncated = false;
  if (owner === undefined) {
    const r = await dictionary(s, id, "select username from all_users order by username", signal, MAX_OWNERS);
    const others = r.rows.map((x) => str(x[0])).filter((o) => o !== resolved);
    owners = others.slice(0, OWNER_SHOWN);
    ownersTruncated = r.truncated;
    moreOwners = others.length > OWNER_SHOWN || r.truncated;
  }
  const list = await dictionary(s, id, `select object_name, object_type ${objects} and ${filterCondition("object_name", filter)} order by object_name fetch first ${limit} rows only`, signal, limit);
  const tables: SchemaTable[] = list.rows.map((r) => ({ name: str(r[0]), kind: str(r[1]) === "VIEW" ? "view" : "table", columns: [] }));
  let truncated = ownersTruncated;
  if (columns && tables.length) {
    const cols = await dictionary(
      s,
      id,
      `select table_name, column_name, data_type, nullable from all_tab_columns where owner = ${ownerLit} and table_name in (${tables.map((t) => lit(t.name)).join(", ")}) order by table_name, column_id`,
      signal,
      MAX_COLUMNS,
    );
    const by = new Map(tables.map((t) => [t.name, t]));
    for (const [table, column, type, nullable] of cols.rows) by.get(str(table))?.columns.push({ name: str(column), type: str(type), nullable: nullable === "Y" });
    truncated = truncated || cols.truncated;
  }
  return { owner: resolved, owners, moreOwners, hits, total, tables, truncated };
}

/** Tables and views of an owner with their columns. The unfiltered result is cached 60 s per (connection, owner). */
export async function querySchema(s: SessionManager, id: string, q: SchemaQuery): Promise<SchemaResult> {
  const owner = q.owner?.trim().toUpperCase() || undefined;
  const filter = q.filter?.map((f) => f.trim()).filter(Boolean);
  if (filter?.length) return fetchSchema(s, id, owner, filter, q.columns, q.limit, q.signal);
  const key = `${id}\0${owner ?? ""}`;
  let hit = cache.get(key);
  if (!hit || clock() - hit.at >= SCHEMA_CACHE_MS) {
    hit = { at: clock(), value: await fetchSchema(s, id, owner, undefined, true, MAX_TABLES, q.signal) };
    cache.set(key, hit);
  }
  const v = hit.value;
  return { ...v, tables: v.tables.slice(0, q.limit).map((t) => ({ ...t, columns: q.columns ? t.columns : [] })) };
}

// ---- table details ----

export interface TableIndex {
  name: string;
  unique: boolean;
  columns: string[];
}
export interface TableConstraint {
  type: string;
  name: string;
  columns: string[];
  condition?: string;
  references?: { owner: string; table: string; columns: string[] };
}
export interface TableDetails {
  owner: string;
  name: string;
  indexes: TableIndex[];
  constraints: TableConstraint[];
  /** Null when the user may not read it or `ddl` was off. */
  ddl: string | null;
}

/** `OWNER.NAME` or `NAME`; both uppercased. */
export function splitName(raw: string, defaultOwner: string): { owner: string; name: string } {
  const [a, b] = raw.trim().replace(/"/g, "").split(".");
  return b ? { owner: a!.toUpperCase(), name: b.toUpperCase() } : { owner: defaultOwner, name: a!.toUpperCase() };
}

function group<T>(rows: unknown[][], key: (r: unknown[]) => string, value: (r: unknown[]) => T): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(value(r));
  }
  return m;
}

/** Details of one table, or null when it does not exist or is not visible. */
export async function queryTable(s: SessionManager, id: string, owner: string, name: string, ddl: boolean, signal?: AbortSignal): Promise<TableDetails | null> {
  const o = lit(owner);
  const n = lit(name);
  const exists = await dictionary(s, id, `select object_type from all_objects where owner = ${o} and object_name = ${n} and object_type in ('TABLE', 'VIEW')`, signal, 1);
  if (!exists.rows.length) return null;
  const type = str(exists.rows[0]![0]);
  const ix = await dictionary(
    s,
    id,
    `select i.index_name, i.uniqueness, c.column_name from all_indexes i join all_ind_columns c on c.index_owner = i.owner and c.index_name = i.index_name where i.table_owner = ${o} and i.table_name = ${n} order by i.index_name, c.column_position`,
    signal,
  );
  const indexes: TableIndex[] = [];
  for (const [index, uniqueness, column] of ix.rows) {
    let last = indexes[indexes.length - 1];
    if (last?.name !== str(index)) indexes.push((last = { name: str(index), unique: uniqueness === "UNIQUE", columns: [] }));
    last.columns.push(str(column));
  }
  const cons = await dictionary(
    s,
    id,
    `select c.constraint_name, c.constraint_type, c.generated, c.search_condition, c.r_owner, c.r_constraint_name, (select r.table_name from all_constraints r where r.owner = c.r_owner and r.constraint_name = c.r_constraint_name) from all_constraints c where c.owner = ${o} and c.table_name = ${n} and c.constraint_type in ('P', 'U', 'R', 'C')`,
    signal,
  );
  const cols = await dictionary(s, id, `select constraint_name, column_name from all_cons_columns where owner = ${o} and table_name = ${n} order by constraint_name, position`, signal);
  const refCols = await dictionary(
    s,
    id,
    `select cc.owner, cc.constraint_name, cc.column_name from all_constraints c join all_cons_columns cc on cc.owner = c.r_owner and cc.constraint_name = c.r_constraint_name where c.owner = ${o} and c.table_name = ${n} and c.constraint_type = 'R' order by cc.owner, cc.constraint_name, cc.position`,
    signal,
  );
  const columnsOf = group(cols.rows, (r) => str(r[0]), (r) => str(r[1]));
  const refColumnsOf = group(refCols.rows, (r) => `${str(r[0])}.${str(r[1])}`, (r) => str(r[2]));
  const constraints: TableConstraint[] = [];
  for (const [cname, ctype, generated, condition, rOwner, rName, rTable] of cons.rows) {
    const c: TableConstraint = { type: str(ctype), name: str(cname), columns: columnsOf.get(str(cname)) ?? [] };
    if (c.type === "C") {
      c.condition = str(condition);
      if (str(generated) === "GENERATED NAME" && /^\s*"[^"]+"\s+IS\s+NOT\s+NULL\s*$/i.test(c.condition)) continue;
    }
    if (c.type === "R") c.references = { owner: str(rOwner), table: str(rTable), columns: refColumnsOf.get(`${str(rOwner)}.${str(rName)}`) ?? [] };
    constraints.push(c);
  }
  constraints.sort((a, b) => "PURC".indexOf(a.type) - "PURC".indexOf(b.type) || a.name.localeCompare(b.name));
  let text: string | null = null;
  if (ddl) {
    try {
      const r = await dictionary(s, id, `select dbms_metadata.get_ddl(${lit(type)}, ${n}, ${o}) from dual`, signal, 1);
      text = r.rows[0]?.[0] == null ? null : str(r.rows[0][0]).trim();
    } catch (e) {
      if (e instanceof AppError && e.code === "timeout") throw e;
    }
  }
  return { owner, name, indexes, constraints, ddl: text };
}

/** Names of the tables and views of an owner (for suggestions). */
export async function tableNames(s: SessionManager, id: string, owner: string | undefined, signal?: AbortSignal): Promise<string[]> {
  const where = owner ? `owner = ${lit(owner)}` : `owner in (${CURRENT_SCHEMA}, 'PUBLIC')`;
  const r = await dictionary(s, id, `select object_name from all_objects where ${where} and object_type in ('TABLE', 'VIEW', 'SYNONYM') and object_name not like 'BIN$%' order by object_name`, signal);
  return r.rows.map((x) => str(x[0]));
}

// ---- explain ----

/** The plan of a statement on a throwaway connection that is rolled back. */
export async function queryExplain(s: SessionManager, id: string, sql: string, signal?: AbortSignal): Promise<PlanRow[]> {
  let r;
  try {
    r = await s.explain(id, sql, { totalMs: DICTIONARY_TIMEOUT_MS, signal });
  } catch (e) {
    if (e instanceof AppError && e.code === "timeout") throw new AppError("internal", "timeout", "The database did not answer in 30 s.");
    throw e;
  }
  return r.rows.map((x) => ({
    depth: Number(x[2] ?? 0),
    operation: str(x[3]),
    options: str(x[4]) || null,
    owner: str(x[5]) || null,
    object: str(x[6]) || null,
    cost: num(x[7]),
    rows: num(x[8]),
    access: str(x[9]) || null,
    filter: str(x[10]) || null,
  }));
}
