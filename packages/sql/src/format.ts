import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { AppError } from "@kedalion/contract";
import { firstKeyword, tokenize } from "@kedalion/lex";
import { isWithPlsql } from "./prepare";

/** One result cell as short text: NULL, ISO date, `<binary N bytes>`, JSON for objects, tabs and newlines folded, cut to `max`. */
export function cellText(value: unknown, max: number): string {
  if (value === null || value === undefined) return "NULL";
  if (value instanceof Uint8Array) return `<binary ${value.length} bytes>`;
  let text: string;
  if (typeof value === "string") text = value;
  else if (value instanceof Date) text = value.toISOString();
  else if (typeof value === "object") text = JSON.stringify(value);
  else text = String(value);
  text = text.replace(/[\t\r\n]+/g, " ");
  return text.length > max ? `${text.slice(0, max)}…(+${text.length - max})` : text;
}

export function tsvRow(row: readonly unknown[], maxCell: number): string {
  return row.map((c) => cellText(c, maxCell)).join("\t");
}

/** Header line and one line per row, tab separated. */
export function tsv(columns: readonly string[], rows: readonly unknown[][], maxCell: number): string {
  return [columns.join("\t"), ...rows.map((r) => tsvRow(r, maxCell))].join("\n");
}

/** The rows as an array of objects; only strings are clipped, bigint becomes a string. */
export function jsonRows(columns: readonly string[], rows: readonly unknown[][], maxCell: number): string {
  const clip = (v: unknown) =>
    typeof v === "string" && v.length > maxCell
      ? `${v.slice(0, maxCell)}…(+${v.length - maxCell})`
      : v instanceof Uint8Array
        ? `<binary ${v.length} bytes>`
        : typeof v === "bigint"
          ? String(v)
          : v;
  return JSON.stringify(rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, clip(r[i])]))));
}

/** Why `sql` is not a read (shown after `Refused: `), or undefined for a SELECT/WITH. The database wrap is the real guard. */
export function writeReason(sql: string): string | undefined {
  const word = firstKeyword(tokenize(sql));
  if (!word) return "empty statement";
  if (word !== "select" && word !== "with") return `${word.toUpperCase()} is not a read`;
  if (isWithPlsql(sql)) return "inline PL/SQL";
  return undefined;
}

export interface PlanRow {
  depth: number;
  operation: string;
  options: string | null;
  owner: string | null;
  object: string | null;
  cost: number | null;
  rows: number | null;
  access: string | null;
  filter: string | null;
}

/** The plan as an indented tree, two spaces per depth. */
export function planText(plan: readonly PlanRow[]): string {
  return plan
    .map((r) => {
      const extra = [
        r.cost !== null ? `cost=${r.cost}` : "",
        r.rows !== null ? `rows=${r.rows}` : "",
        r.access ? `access: ${r.access}` : "",
        r.filter ? `filter: ${r.filter}` : "",
      ].filter(Boolean);
      const object = r.object ? ` ${r.owner ? `${r.owner}.` : ""}${r.object}` : "";
      return `${"  ".repeat(r.depth)}${r.operation}${r.options ? ` ${r.options}` : ""}${object}${extra.length ? `  (${extra.join("; ")})` : ""}`;
    })
    .join("\n");
}

const invalid = (message: string) => new AppError("invalid", "invalid_args", message);

/** The `saveTo` rule: absolute path, file must not exist. Call before the work. */
export async function checkSaveTo(path: string): Promise<void> {
  if (!isAbsolute(path)) throw invalid(`Pass an absolute path, not ${path}`);
  if (await stat(path).then(() => true, () => false)) throw invalid(`${path} already exists; pass a new path`);
}

/** Writes atomically (`.kd-tmp` + rename), creating parent folders. */
export async function saveFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.kd-tmp`;
  try {
    await writeFile(tmp, content);
    await rename(tmp, path);
  } catch (e) {
    throw new AppError("internal", "save_failed", `Could not write ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export const clamp = (v: unknown, def: number, min: number, max: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(Math.trunc(v), min), max) : def;
