/** The `data.sql.*` settings and the display format of a cell (data-ui.md L25, L45-59). */
import type { SqlColumn } from "./client";

export const COPY_FORMATS = ["tsv", "csv", "markdown", "json", "insert"] as const;
export type CopyFormat = (typeof COPY_FORMATS)[number];

export interface ResultFormat {
  nullText: string;
  dateFormat: string;
  hideMidnight: boolean;
  timestampFormat: string;
  thousandsSeparator: boolean;
}
export interface SqlSettings {
  maxRows: number;
  copyFormat: CopyFormat;
  confirmDestructive: boolean;
  /** Seconds; 0 is no limit. */
  queryTimeout: number;
  results: ResultFormat;
}

export function sqlSettings(setting: <T>(key: string) => T): SqlSettings {
  const get = <T>(key: string, fallback: T): T => setting<T | undefined>(`data.sql.${key}`) ?? fallback;
  return {
    maxRows: get("maxRows", 1000),
    copyFormat: get<CopyFormat>("copyFormat", "markdown"),
    confirmDestructive: get("confirmDestructive", true),
    queryTimeout: get("queryTimeout", 0),
    results: {
      nullText: get("results.nullText", "NULL"),
      dateFormat: get("results.dateFormat", "yyyy-MM-dd HH:mm:ss"),
      hideMidnight: get("results.hideMidnight", false),
      timestampFormat: get("results.timestampFormat", "yyyy-MM-dd HH:mm:ss.SSS"),
      thousandsSeparator: get("results.thousandsSeparator", false),
    },
  };
}

export const rawText = (value: unknown): string =>
  value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?)?/;
const PLAIN_NUMBER = /^([+-]?)(\d+)(\.\d+)?$/;
const TOKENS = /yyyy|MM|dd|HH|mm|ss|SSS/g;

function formatDate(m: RegExpExecArray, format: string): string {
  const parts: Record<string, string> = {
    yyyy: m[1]!,
    MM: m[2]!,
    dd: m[3]!,
    HH: m[4] ?? "00",
    mm: m[5] ?? "00",
    ss: m[6] ?? "00",
    SSS: (m[7] ?? "").padEnd(3, "0").slice(0, 3),
  };
  return format.replace(TOKENS, (token) => parts[token]!);
}

/** The cell as shown, and as copied by tsv, csv and markdown. */
export function cellDisplay(value: unknown, column: Pick<SqlColumn, "kind" | "timestamp">, format: ResultFormat): string {
  if (value === null || value === undefined) return format.nullText;
  const text = rawText(value);
  if (column.kind === "date") {
    const m = ISO.exec(text);
    if (m) {
      if (column.timestamp) return formatDate(m, format.timestampFormat);
      const midnight = [m[4], m[5], m[6]].every((p) => (p ?? "00") === "00");
      const date = format.hideMidnight && midnight ? format.dateFormat.replace(/[ T]*(HH|mm|ss|SSS).*$/, "") : format.dateFormat;
      return formatDate(m, date);
    }
  }
  if (column.kind === "number" && format.thousandsSeparator) {
    const m = PLAIN_NUMBER.exec(text);
    if (m) return `${m[1]}${m[2]!.replace(/\B(?=(\d{3})+$)/g, ",")}${m[3] ?? ""}`;
  }
  return text;
}
