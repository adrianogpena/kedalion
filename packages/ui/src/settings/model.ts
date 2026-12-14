import type { SettingsField, SettingsSchema } from "../core/config";
import { settingsStrings as S } from "../strings/settings";
import { pageOf, rowExtras, type Getter, type RowExtra, type RowKind } from "./row-extras";

export type Rec = Record<string, unknown>;
export type Column = { key: string; label: string };

export type Row = {
  id: string;
  label: string;
  group: string;
  page: string;
  description: string;
  kind: RowKind;
  field: SettingsField;
  extra: RowExtra;
  options: string[];
  min?: number;
  max?: number;
  integer: boolean;
  columns: Column[];
};

export type Coerced = { ok: true; value: unknown } | { ok: false; error: string };

function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function typeOf(s: Rec): string | undefined {
  const t = s.type;
  if (typeof t === "string") return t;
  if (Array.isArray(t)) return t.find((x): x is string => typeof x === "string" && x !== "null");
  return undefined;
}

function enumOf(s: Rec): string[] {
  if (Array.isArray(s.enum)) return s.enum.map(String);
  for (const key of ["anyOf", "oneOf"] as const) {
    const alts = s[key];
    if (!Array.isArray(alts)) continue;
    const out: string[] = [];
    for (const a of alts) {
      if (!isRec(a)) return [];
      if ("const" in a) out.push(String(a.const));
      else if (Array.isArray(a.enum)) out.push(...a.enum.map(String));
      else return [];
    }
    return out;
  }
  if ("const" in s) return [String(s.const)];
  return [];
}

/** The schema constant behind an option, so a numeric choice is saved as a number. */
function constOf(s: Rec, v: string): unknown {
  const alts = Array.isArray(s.anyOf) ? s.anyOf : Array.isArray(s.oneOf) ? s.oneOf : [];
  const hit = alts.find((a) => isRec(a) && "const" in a && String(a.const) === v);
  return isRec(hit) ? hit.const : v;
}

function columnsOf(items: unknown): Column[] {
  if (!isRec(items) || !isRec(items.properties)) return [];
  return Object.keys(items.properties).map((key) => ({ key, label: key }));
}

function inferKind(s: Rec): RowKind {
  if (enumOf(s).length > 0) return "select";
  switch (typeOf(s)) {
    case "boolean":
      return "switch";
    case "number":
    case "integer":
      return "number";
    case "string":
      return "text";
    case "array": {
      const items = isRec(s.items) ? s.items : {};
      return typeOf(items) === "object" ? "records" : "list";
    }
    case "object":
      return isRec(s.additionalProperties) ? "map" : "custom";
    default:
      return "text";
  }
}

export function buildRow(field: SettingsField, group: string): Row {
  const extra = rowExtras[field.key] ?? {};
  const s = field.schema;
  const kind = extra.kind ?? inferKind(s);
  const type = typeOf(s);
  const columns = extra.columns ?? columnsOf(s.items);
  const description =
    extra.description ?? (typeof s.description === "string" ? s.description : "");
  const row: Row = {
    id: field.key,
    label: field.label,
    group: extra.group ?? group,
    page: pageOf(field.key),
    description,
    kind,
    field,
    extra,
    options: extra.options ?? enumOf(s),
    integer: type === "integer",
    columns,
  };
  const min = extra.min ?? (typeof s.minimum === "number" ? s.minimum : undefined);
  const max = extra.max ?? (typeof s.maximum === "number" ? s.maximum : undefined);
  if (min !== undefined) row.min = min;
  if (max !== undefined) row.max = max;
  return row;
}

export function buildRows(schema: SettingsSchema): Row[] {
  const out: Row[] = [];
  for (const g of schema.groups) for (const f of g.fields) out.push(buildRow(f, g.name));
  return out;
}

export function isVisible(row: Row, get: Getter): boolean {
  return !row.extra.when || row.extra.when(get);
}

export function isModified(row: Row, value: unknown): boolean {
  if (row.extra.modified) return row.extra.modified(value, row.field.default);
  return JSON.stringify(value ?? null) !== JSON.stringify(row.field.default ?? null);
}

export function parseArgs(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? "");
  return out;
}

export function formatArgs(args: unknown): string {
  if (!Array.isArray(args)) return "";
  return args.map((a) => (/\s/.test(String(a)) ? `"${String(a)}"` : String(a))).join(" ");
}

export function formatDefault(row: Row): string {
  const d = row.field.default;
  if (typeof d === "boolean") return d ? S.on : S.off;
  if (d === "" || d === undefined || d === null) return S.empty;
  if (Array.isArray(d)) return d.length === 0 ? S.empty : d.map(String).join(" ");
  if (isRec(d)) return Object.keys(d).length === 0 ? S.empty : "";
  return String(d);
}

export function rangeText(row: Row): string {
  if (row.extra.rangeLabel) return row.extra.rangeLabel;
  if (row.kind !== "number" || (row.min === undefined && row.max === undefined)) return "";
  return S.range(row.min, row.max);
}

/** Validates a raw control value and turns it into the value to save (numbers clamp, never fail). */
export function coerce(row: Row, raw: unknown, current: unknown): Coerced {
  const s = row.field.schema;
  switch (row.kind) {
    case "switch":
      return { ok: true, value: Boolean(raw) };
    case "number": {
      let n = typeof raw === "number" ? raw : Number(String(raw).trim());
      if (String(raw).trim() === "" || !Number.isFinite(n)) n = Number(current);
      if (!Number.isFinite(n)) n = Number(row.field.default ?? 0);
      if (row.min !== undefined) n = Math.max(row.min, n);
      if (row.max !== undefined) n = Math.min(row.max, n);
      if (row.integer) n = Math.round(n);
      return { ok: true, value: n };
    }
    case "select":
    case "segmented": {
      const v = String(raw);
      return row.options.includes(v) ? { ok: true, value: constOf(s, v) } : { ok: false, error: S.errUnknownValue };
    }
    case "args": {
      const a = Array.isArray(raw) ? raw.map(String) : parseArgs(String(raw));
      if (a.length > 50 || a.some((x) => x.length > 300)) return { ok: false, error: S.errArgs };
      return { ok: true, value: a };
    }
    case "list": {
      const a = (Array.isArray(raw) ? raw : []).map((x) => String(x).trim()).filter(Boolean);
      const max = typeof s.maxItems === "number" ? s.maxItems : undefined;
      if (max !== undefined && a.length > max) return { ok: false, error: S.errTooMany(max) };
      return { ok: true, value: a };
    }
    case "map": {
      const out: Rec = {};
      for (const pair of Array.isArray(raw) ? raw : []) {
        const [k, v] = pair as [unknown, unknown];
        const key = String(k).trim();
        if (!key) continue;
        if (key in out) return { ok: false, error: S.errDuplicateKey(key) };
        out[key] = String(v ?? "").trim();
      }
      return { ok: true, value: out };
    }
    case "records": {
      const rows = (Array.isArray(raw) ? raw : []) as Rec[];
      const kept = rows
        .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v ?? "").trim()])))
        .filter((r) => Object.values(r).some((v) => v !== ""));
      const max = typeof s.maxItems === "number" ? s.maxItems : undefined;
      if (max !== undefined && kept.length > max) return { ok: false, error: S.errTooMany(max) };
      return { ok: true, value: kept };
    }
    case "custom":
      return { ok: true, value: raw };
    default: {
      const v = String(raw ?? "").trim();
      const max = typeof s.maxLength === "number" ? s.maxLength : undefined;
      if (max !== undefined && v.length > max) return { ok: false, error: S.errTooLong(max) };
      if (typeof s.pattern === "string" && v !== "") {
        try {
          if (!new RegExp(s.pattern).test(v)) return { ok: false, error: S.errFormat };
        } catch {
          /* an unusable pattern is the server's to judge */
        }
      }
      return { ok: true, value: v };
    }
  }
}

/** The draft shape of a draft-edited row. */
export function draftOf(row: Row, value: unknown): unknown[] {
  if (row.kind === "list") return Array.isArray(value) ? value.map(String) : [];
  if (row.kind === "map") return isRec(value) ? Object.entries(value).map(([k, v]) => [k, String(v)]) : [];
  return Array.isArray(value) ? (value as Rec[]).map((r) => ({ ...r })) : [];
}

export function emptyDraftItem(row: Row): unknown {
  if (row.kind === "list") return "";
  if (row.kind === "map") return ["", ""];
  return Object.fromEntries(row.columns.map((c) => [c.key, ""]));
}

export type Query = { modified: boolean; id: string | null; text: string };

export function parseQuery(s: string): Query {
  return {
    modified: /@modified/.test(s),
    id: /@id:(\S+)/.exec(s)?.[1] ?? null,
    text: s.replace(/@modified|@id:\S+/g, "").trim().toLowerCase(),
  };
}

export type SearchContext = { get: Getter; value(row: Row): unknown };

export function searchRows(rows: Row[], query: string, ctx: SearchContext): Row[] {
  const q = parseQuery(query);
  return rows.filter(
    (r) =>
      isVisible(r, ctx.get) &&
      (!q.modified || isModified(r, ctx.value(r))) &&
      (!q.id || r.id === q.id) &&
      (!q.text || `${r.label} ${r.description} ${r.id}`.toLowerCase().includes(q.text)),
  );
}
