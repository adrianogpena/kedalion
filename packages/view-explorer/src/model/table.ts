/** Delimited text as a table, with the filter and sort that the HAR table shares (explorer.md L225). */

/** Most rows drawn at once; the filter and the sort still cover all of them. */
export const ROW_LIMIT = 2000;
const TYPE_SAMPLE = 60;

/** null is a cell its row does not have; it shows as `NULL`. */
export type Cell = string | null;
export type ColumnType = "number" | "date" | "boolean" | "text";
export interface TableData {
  header: string[];
  types: ColumnType[];
  rows: Cell[][];
}
export interface ParseError {
  error: string;
}
export interface Sort {
  column: number;
  desc: boolean;
}

/** RFC 4180: quoted fields may hold the delimiter, quotes and line breaks. A quote left open runs to the end. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** A `.tsv` file uses tabs; any other uses `;` when the first line has more of them than commas. */
export function delimiterOf(name: string, text: string): string {
  if (/\.tsv$/i.test(name)) return "\t";
  const first = text.slice(0, text.search(/\r|\n|$/));
  const count = (ch: string) => first.split(ch).length - 1;
  return count(";") > count(",") ? ";" : ",";
}

const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])([T ]\d\d:\d\d(:\d\d([.,]\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/;
const isNumber = (value: string) => value.trim() !== "" && !Number.isNaN(Number(value));

function columnType(rows: readonly Cell[][], column: number): ColumnType {
  const sample: string[] = [];
  for (let i = 0; i < rows.length && sample.length < TYPE_SAMPLE; i++) {
    const value = rows[i]![column];
    if (value && value !== "NULL") sample.push(value);
  }
  if (!sample.length) return "text";
  if (sample.every(isNumber)) return "number";
  if (sample.every((v) => ISO_DATE.test(v))) return "date";
  if (sample.every((v) => v === "true" || v === "false")) return "boolean";
  return "text";
}

/** `name` is the effective name (`effectiveName`), so an associated `.tsv` gets its tab. The first row is the header. */
export function parseTable(name: string, text: string): TableData | ParseError {
  try {
    const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const all = parseDelimited(source, delimiterOf(name, source));
    const width = all.reduce((max, row) => Math.max(max, row.length), 0);
    const first = all[0] ?? [];
    const header = Array.from({ length: width }, (_, i) => first[i] ?? "");
    const rows = all.slice(1).map((row) => {
      const cells: Cell[] = row;
      while (cells.length < width) cells.push(null);
      return cells;
    });
    return { header, types: header.map((_, i) => columnType(rows, i)), rows };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Orders cells as numbers when both are numeric, else as text. */
export function compareCells(a: string, b: string): number {
  return isNumber(a) && isNumber(b) ? Number(a) - Number(b) : collator.compare(a, b);
}

/** A header click: ascending, descending, none. */
export function nextSort(sort: Sort | null, column: number): Sort | null {
  if (sort?.column !== column) return { column, desc: false };
  return sort.desc ? null : { column, desc: true };
}

/** Rows with any cell holding `filter` (case-insensitive), in sort order; `rows` is not changed. */
export function viewRows<T>(rows: readonly T[], cellsOf: (row: T) => readonly Cell[], filter: string, sort: Sort | null): readonly T[] {
  const query = filter.trim().toLowerCase();
  const found = query ? rows.filter((row) => cellsOf(row).some((c) => c?.toLowerCase().includes(query))) : rows;
  if (!sort) return found;
  const sign = sort.desc ? -1 : 1;
  return [...found].sort((a, b) => sign * compareCells(cellsOf(a)[sort.column] ?? "", cellsOf(b)[sort.column] ?? ""));
}
