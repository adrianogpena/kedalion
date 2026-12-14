/** Copy and export formats of result rows (data-ui.md L24, L27-30). */
import type { SqlColumn } from "./client";
import { cellDisplay, type CopyFormat, rawText, type ResultFormat } from "./format";

export const EXPORT_ROWS = 10_000;

type Rows = readonly (readonly unknown[])[];

const DEFAULT_TABLE_NAME = "table_name";
const SIMPLE_SELECT = /^\s*select\b[\s\S]*?\bfrom\s+((?:"[^"]+"|[\w$#]+)(?:\s*\.\s*(?:"[^"]+"|[\w$#]+))?)\s*(?:where\b|order\b|group\b|having\b|fetch\b|;|\/|$)/i;

/** The table of a simple `select ... from [owner.]name` statement, else `table_name`. */
export function tableOf(sql: string | undefined): string {
  const m = sql ? SIMPLE_SELECT.exec(sql) : null;
  return m ? m[1]!.replace(/\s*\.\s*/g, ".") : DEFAULT_TABLE_NAME;
}

/** JSON keys for the column labels: a repeated label gets `_2`, `_3`, so no column is lost. */
export function uniqueLabels(labels: string[]): string[] {
  const used = new Set<string>();
  return labels.map((label) => {
    let key = label;
    for (let n = 2; used.has(key); n++) key = `${label}_${n}`;
    used.add(key);
    return key;
  });
}

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const ISO_DATE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}:\d{2})(\.\d+)?)?/;

export function sqlLiteral(value: unknown, column: Pick<SqlColumn, "kind" | "timestamp">): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  const text = rawText(value);
  if (column.kind === "number" && NUMERIC.test(text)) return text;
  const date = column.kind === "date" ? ISO_DATE.exec(text) : null;
  if (date) {
    const time = date[2] ?? "00:00:00";
    if (column.timestamp) return `TO_TIMESTAMP('${date[1]} ${time}${date[3] ?? ""}', 'YYYY-MM-DD HH24:MI:SS${date[3] ? ".FF" : ""}')`;
    return `TO_DATE('${date[1]} ${time}', 'YYYY-MM-DD HH24:MI:SS')`;
  }
  return `'${text.replace(/'/g, "''")}'`;
}

const sqlName = (label: string) => (/^[A-Z][A-Z0-9_$#]*$/.test(label) ? label : `"${label.replace(/"/g, '""')}"`);
const csvField = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
const csv = (lines: string[][]) => lines.map((cells) => cells.map(csvField).join(",")).join("\r\n");
const tsvField = (text: string) => text.replace(/[\t\r\n]+/g, " ");
const mdCell = (text: string) => text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r\n|\r|\n/g, "<br>");

function json(columns: readonly SqlColumn[], rows: Rows): string {
  const keys = uniqueLabels(columns.map((c) => c.name));
  return JSON.stringify(
    rows.map((r) => Object.fromEntries(keys.map((key, i) => [key, r[i] ?? null]))),
    null,
    2,
  );
}

/** The clipboard text of `rows`; `sql` names the table of `insert`. */
export function formatCopy(format: CopyFormat, columns: readonly SqlColumn[], rows: Rows, display: ResultFormat, sql?: string): string {
  const names = columns.map((c) => c.name);
  const shown = () => rows.map((r) => columns.map((c, i) => cellDisplay(r[i], c, display)));
  switch (format) {
    case "tsv":
      return [names, ...shown()].map((cells) => cells.map(tsvField).join("\t")).join("\n");
    case "csv":
      return csv([names, ...shown()]);
    case "markdown": {
      const line = (cells: string[]) => `| ${cells.map(mdCell).join(" | ")} |`;
      return [line(names), line(names.map(() => "---")), ...shown().map(line)].join("\n");
    }
    case "json":
      return json(columns, rows);
    case "insert": {
      const table = tableOf(sql);
      const list = names.map(sqlName).join(", ");
      return rows.map((r) => `INSERT INTO ${table} (${list}) VALUES (${columns.map((c, i) => sqlLiteral(r[i], c)).join(", ")});`).join("\n");
    }
  }
}

/** The file text of an export: raw values, at most `EXPORT_ROWS` rows. */
export function formatExport(format: "csv" | "json", columns: readonly SqlColumn[], rows: Rows): string {
  const slice = rows.slice(0, EXPORT_ROWS);
  return format === "json" ? json(columns, slice) : csv([columns.map((c) => c.name), ...slice.map((r) => columns.map((_, i) => rawText(r[i])))]);
}
