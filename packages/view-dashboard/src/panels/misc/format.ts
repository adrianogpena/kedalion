/** Pure JSON and XML tools of the formatters panel; errors carry the offset of the first problem. */

export type FormatOp = "format" | "minify" | "validate" | "sort";

export interface FormatError {
  pos: number;
  reason: string;
}

export type FormatResult = { ok: true; text: string } | { ok: false; error: FormatError };

/** 1-based line and column of an offset. */
export function lineCol(text: string, pos: number): { line: number; col: number } {
  const before = text.slice(0, pos).split("\n");
  return { line: before.length, col: (before[before.length - 1] ?? "").length + 1 };
}

/* ---- JSON ---- */

const WS = /[ \t\r\n]/;
const NUMBER = /-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/y;

/** The first syntax error of a JSON text, or null. */
export function jsonError(text: string): FormatError | null {
  let i = 0;
  const fail = (reason: string, at = i): FormatError => ({ pos: at, reason });
  const ws = (): void => {
    while (i < text.length && WS.test(text[i] as string)) i++;
  };
  const value = (depth: number): FormatError | null => {
    if (depth > 200) return fail("Nesting is too deep");
    ws();
    const c = text[i];
    if (c === undefined) return fail("Unexpected end of input");
    if (c === "{") {
      i++;
      ws();
      if (text[i] === "}") {
        i++;
        return null;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') return fail("Expected a string key");
        const k = string();
        if (k) return k;
        ws();
        if (text[i] !== ":") return fail("Expected ':'");
        i++;
        const v = value(depth + 1);
        if (v) return v;
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "}") {
          i++;
          return null;
        }
        return fail(text[i] === undefined ? "Unexpected end of input" : "Expected ',' or '}'");
      }
    }
    if (c === "[") {
      i++;
      ws();
      if (text[i] === "]") {
        i++;
        return null;
      }
      for (;;) {
        const v = value(depth + 1);
        if (v) return v;
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "]") {
          i++;
          return null;
        }
        return fail(text[i] === undefined ? "Unexpected end of input" : "Expected ',' or ']'");
      }
    }
    if (c === '"') return string();
    for (const lit of ["true", "false", "null"]) {
      if (text.startsWith(lit, i)) {
        i += lit.length;
        return null;
      }
    }
    NUMBER.lastIndex = i;
    const m = NUMBER.exec(text);
    if (m) {
      i += m[0].length;
      return null;
    }
    return fail(`Unexpected '${c}'`);
  };
  const string = (): FormatError | null => {
    const start = i;
    i++;
    while (i < text.length) {
      const c = text[i] as string;
      if (c === '"') {
        i++;
        return null;
      }
      if (c === "\n" || c < " ") return fail("Control character in string");
      if (c === "\\") {
        const n = text[i + 1];
        if (n === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) return fail("Bad unicode escape", i);
          i += 6;
          continue;
        }
        if (n === undefined || !'"\\/bfnrt'.includes(n)) return fail("Bad escape", i);
        i += 2;
        continue;
      }
      i++;
    }
    return fail("Unterminated string", start);
  };
  const err = value(0);
  if (err) return err;
  ws();
  return i < text.length ? fail("Unexpected content after the value") : null;
}

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sortKeys)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
        )
      : v;

export function jsonTool(text: string, op: FormatOp): FormatResult {
  const error = jsonError(text);
  if (error) return { ok: false, error };
  const parsed: unknown = JSON.parse(text);
  if (op === "minify") return { ok: true, text: JSON.stringify(parsed) };
  if (op === "sort") return { ok: true, text: JSON.stringify(sortKeys(parsed), null, 2) };
  if (op === "format") return { ok: true, text: JSON.stringify(parsed, null, 2) };
  return { ok: true, text };
}

/* ---- XML ---- */

type XNode =
  | { t: "el"; name: string; attrs: string; kids: XNode[]; self: boolean }
  | { t: "text"; text: string }
  | { t: "raw"; text: string };

const NAME = /^[A-Za-z_:][\w:.-]*$/;
const ATTRS = /^(?:\s+[^\s=/>"']+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*$/;

/** Parses well-formed XML into a tree; the error holds the offset of the first problem. */
function parseXml(text: string): { ok: true; root: XNode[] } | { ok: false; error: FormatError } {
  const root: XNode[] = [];
  const stack: { name: string; at: number; kids: XNode[] }[] = [];
  let kids = root;
  let rootCount = 0;
  let i = 0;
  const fail = (reason: string, pos: number) => ({ ok: false as const, error: { pos, reason } });
  while (i < text.length) {
    if (text[i] !== "<") {
      const end = text.indexOf("<", i);
      const chunk = text.slice(i, end < 0 ? text.length : end);
      if (chunk.trim() !== "") {
        if (stack.length === 0) return fail("Text outside the root element", i + chunk.length - chunk.trimStart().length);
        kids.push({ t: "text", text: chunk });
      }
      i = end < 0 ? text.length : end;
      continue;
    }
    const special = [
      ["<!--", "-->"],
      ["<![CDATA[", "]]>"],
      ["<?", "?>"],
    ] as const;
    const sp = special.find(([open]) => text.startsWith(open, i));
    if (sp) {
      const end = text.indexOf(sp[1], i + sp[0].length);
      if (end < 0) return fail(`Missing ${sp[1]}`, i);
      if (sp[0] === "<![CDATA[" && stack.length === 0) return fail("CDATA outside the root element", i);
      kids.push({ t: "raw", text: text.slice(i, end + sp[1].length) });
      i = end + sp[1].length;
      continue;
    }
    if (text.startsWith("<!", i)) {
      const end = text.indexOf(">", i);
      if (end < 0) return fail("Missing '>'", i);
      kids.push({ t: "raw", text: text.slice(i, end + 1) });
      i = end + 1;
      continue;
    }
    let j = i + 1;
    let quote = "";
    while (j < text.length && (quote || text[j] !== ">")) {
      const c = text[j] as string;
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === "<") return fail("Unexpected '<' inside a tag", j);
      j++;
    }
    if (j >= text.length) return fail("Missing '>'", i);
    const inner = text.slice(i + 1, j);
    if (inner.startsWith("/")) {
      const name = inner.slice(1).trim();
      const open = stack.pop();
      if (!open) return fail(`Unexpected closing tag </${name}>`, i);
      if (open.name !== name) return fail(`Expected </${open.name}> but found </${name}>`, i);
      kids = stack.length ? (stack[stack.length - 1] as (typeof stack)[number]).kids : root;
      i = j + 1;
      continue;
    }
    const self = inner.endsWith("/");
    const body = self ? inner.slice(0, -1) : inner;
    const m = /^[^\s]+/.exec(body);
    const name = m?.[0] ?? "";
    if (!NAME.test(name)) return fail(`Bad tag name '${name}'`, i + 1);
    const attrs = body.slice(name.length);
    if (!ATTRS.test(attrs)) return fail(`Malformed attributes in <${name}>`, i + 1 + name.length);
    if (stack.length === 0 && ++rootCount > 1) return fail("More than one root element", i);
    const node: XNode = { t: "el", name, attrs: attrs.replace(/\s+$/, ""), kids: [], self };
    kids.push(node);
    if (!self) {
      stack.push({ name, at: i, kids: node.kids });
      kids = node.kids;
    }
    i = j + 1;
  }
  const open = stack[stack.length - 1];
  if (open) return fail(`Unclosed <${open.name}>`, open.at);
  if (rootCount === 0) return fail("No root element", 0);
  return { ok: true, root };
}

const openTag = (n: Extract<XNode, { t: "el" }>): string => `<${n.name}${n.attrs}${n.self ? "/" : ""}>`;

function minifyNode(n: XNode): string {
  if (n.t === "text") return n.text.trim();
  if (n.t === "raw") return n.text;
  return n.self ? openTag(n) : `${openTag(n)}${n.kids.map(minifyNode).join("")}</${n.name}>`;
}

function formatNode(n: XNode, depth: number, out: string[]): void {
  const pad = "  ".repeat(depth);
  if (n.t === "text") out.push(pad + n.text.trim());
  else if (n.t === "raw") out.push(pad + n.text);
  else if (n.self || n.kids.length === 0) out.push(pad + (n.self ? openTag(n) : `${openTag(n)}</${n.name}>`));
  else if (n.kids.length === 1 && (n.kids[0] as XNode).t === "text") out.push(`${pad}${openTag(n)}${(n.kids[0] as { text: string }).text.trim()}</${n.name}>`);
  else {
    out.push(pad + openTag(n));
    for (const k of n.kids) formatNode(k, depth + 1, out);
    out.push(`${pad}</${n.name}>`);
  }
}

export function xmlTool(text: string, op: Exclude<FormatOp, "sort">): FormatResult {
  const res = parseXml(text);
  if (!res.ok) return res;
  if (op === "validate") return { ok: true, text };
  if (op === "minify") return { ok: true, text: res.root.map(minifyNode).join("") };
  const out: string[] = [];
  for (const n of res.root) formatNode(n, 0, out);
  return { ok: true, text: out.join("\n") };
}
