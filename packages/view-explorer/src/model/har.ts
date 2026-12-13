/** A browser HAR capture as a request table (explorer.md L227); filter and sort are `viewRows` of the table. */
import type { ParseError } from "./table";

export type MethodClass = "get" | "write" | "delete";
export type StatusClass = "2xx" | "3xx" | "4xx" | "5xx";
export interface HarRow {
  /** Method, URL, status, type, size in bytes, time in ms. */
  cells: [string, string, string, string, string, string];
  methodClass: MethodClass | null;
  statusClass: StatusClass | null;
}
export interface Har {
  rows: HarRow[];
  summary: { count: number; bytes: number };
}

interface Entry {
  time?: unknown;
  request?: { method?: unknown; url?: unknown };
  response?: { status?: unknown; content?: { size?: unknown; mimeType?: unknown }; bodySize?: unknown };
}

const METHODS: Record<string, MethodClass> = { GET: "get", POST: "write", PUT: "write", PATCH: "write", DELETE: "delete" };
const STATUSES: Record<string, StatusClass> = { "2": "2xx", "3": "3xx", "4": "4xx", "5": "5xx" };

/** `{error}` holds the parser's message, or `log.entries` when there is no entry list. */
export function parseHar(text: string): Har | ParseError {
  try {
    const root = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as { log?: { entries?: unknown } } | null;
    const entries = root?.log?.entries;
    if (!Array.isArray(entries)) return { error: "log.entries" };
    let bytes = 0;
    const rows = (entries as (Entry | null)[]).map((e): HarRow => {
      const method = String(e?.request?.method ?? "");
      const status = String(e?.response?.status ?? "");
      const size = Math.max(0, Number(e?.response?.content?.size ?? e?.response?.bodySize ?? 0) || 0);
      const type = String(e?.response?.content?.mimeType ?? "").split(";")[0]!;
      const time = Math.round(Number(e?.time ?? 0) || 0);
      bytes += size;
      const name = method.toUpperCase();
      return {
        cells: [method, String(e?.request?.url ?? ""), status, type, String(size), String(time)],
        methodClass: Object.hasOwn(METHODS, name) ? METHODS[name]! : null,
        statusClass: /^\d{3}$/.test(status) ? (STATUSES[status[0]!] ?? null) : null,
      };
    });
    return { rows, summary: { count: rows.length, bytes } };
  } catch (err) {
    return { error: (err as Error).message };
  }
}
