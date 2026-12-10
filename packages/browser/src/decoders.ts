// Node-free (imported by the web view in P4). Spec: browser.md L267-276 (RPC decoder, compact URL, static types).

/** CDP resource types (lower-cased) hidden by the compact network view when they succeeded. */
export const STATIC_TYPES: readonly string[] = ["image", "stylesheet", "script", "font", "media", "manifest", "texttrack", "ping", "other"];

export const ARGS_CAP = 160;
const COMPACT_VALUE_MAX = 40;

interface Op {
  operation: string;
  args: string;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
}

function xmlOf(body: string): string {
  const m = /(?:^|&)_transaction=([^&]*)/.exec(body);
  if (m) return safeDecode(m[1]!);
  return body.includes("%3C") ? safeDecode(body) : body;
}

function summarizeValues(segment: string): string {
  const values = /<values(?:\s[^>]*)?>([\s\S]*?)(?:<\/values>|$)/.exec(segment)?.[1] ?? "";
  const leaves = [...values.matchAll(/<(\w+)(?:\s[^>]*)?>([^<]*)<\/\1>/g)].map((m) => `${m[1]}=${m[2]!.trim()}`);
  const text = leaves.length ? leaves.join(", ") : values.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return text.length > ARGS_CAP ? `${text.slice(0, ARGS_CAP - 3)}...` : text;
}

/** GWT-RPC body `7|0|<n>|base|strongName|service|method|...`. */
function gwtOp(body: string): Op | null {
  const parts = body.split("|");
  if (!/^\d+$/.test(parts[0] ?? "") || !/^\d+$/.test(parts[1] ?? "") || !/^\d+$/.test(parts[2] ?? "")) return null;
  const count = Number(parts[2]);
  const strings = parts.slice(3, 3 + count);
  if (strings.length < 4 || strings.length < count) return null;
  return { operation: `${strings[2]!.split(".").pop()}.${strings[3]}`, args: "" };
}

function ops(body: string | undefined): Op[] {
  if (!body) return [];
  const gwt = gwtOp(body);
  if (gwt) return [gwt];
  const xml = xmlOf(body);
  const starts = [...xml.matchAll(/<operation>([^<]*)<\/operation>/g)];
  return starts.map((m, i) => {
    const end = starts[i + 1]?.index ?? xml.length;
    return { operation: m[1]!.trim(), args: summarizeValues(xml.slice(m.index! + m[0].length, end)) };
  });
}

/** One entry per operation: `Service.method` (GWT-RPC) or `operation` / `operation(args)` (SmartGWT XML). */
export function decodeOperations(_url: string, body: string | undefined): string[] {
  return ops(body).map((o) => (o.args ? `${o.operation}(${o.args})` : o.operation));
}

/** `<last URL path segment>: <first op>[ +N]`; empty when the request carries no operations. */
export function summarizeRequest(url: string, body: string | undefined): string {
  const list = ops(body);
  if (!list.length) return "";
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    // keep the raw url
  }
  const name = path.split("/").filter(Boolean).pop() ?? "rpc";
  return `${name}: ${list[0]!.operation}${list.length > 1 ? ` +${list.length - 1}` : ""}`;
}

/** Path plus query values up to 40 chars; longer ones become `name=...`. */
export function compactUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const parts = [...u.searchParams].map(([k, v]) => (v.length <= COMPACT_VALUE_MAX ? `${k}=${v}` : `${k}=...`));
  return u.pathname + (parts.length ? `?${parts.join("&")}` : "");
}
