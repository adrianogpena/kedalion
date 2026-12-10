// Text helpers of browser_network_detail: header filtering, readable bodies, body slices. Spec: browser.md L129.

export const BODY_SLICE = 8000;
export const BODY_SLICE_MIN = 100;
export const BODY_SLICE_MAX = 15_000;
export const REQUEST_BODY_SLICE = 3000;
const GREP_CONTEXT = 2;
const GREP_LINE_CUT = 500;

const SECRET_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token)$/i;
/** Browser boilerplate that is the same on every request; counted, not listed, unless allHeaders. */
const BORING_HEADER = /^(sec-.*|user-agent|accept-encoding|accept-language|accept|priority|connection|pragma|:authority|:method|:path|:scheme|referer|cache-control|x-amzn-trace-id|date|vary|strict-transport-security)$/i;

/** One `name: value` line per header; credentials show only their length, boilerplate is counted. */
export function headerLines(h: Record<string, string>, all = false): string {
  const entries = Object.entries(h);
  const shown = all ? entries : entries.filter(([k]) => !BORING_HEADER.test(k));
  const lines = shown.map(([k, v]) => `${k}: ${SECRET_HEADER.test(k) ? `[hidden, ${String(v).length} chars]` : v}`);
  if (shown.length < entries.length) lines.push(`(${entries.length - shown.length} browser boilerplate headers hidden; allHeaders=true shows them)`);
  return lines.join("\n");
}

const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
};

function indentXml(xml: string): string {
  const out: string[] = [];
  let depth = 0;
  for (const tok of xml.match(/<[^>]+>|[^<]+/g) ?? []) {
    const t = tok.trim();
    if (!t) continue;
    if (t.startsWith("</")) {
      depth = Math.max(depth - 1, 0);
      out.push("  ".repeat(depth) + t);
    } else if (t.startsWith("<?") || t.startsWith("<!") || t.endsWith("/>") || !t.startsWith("<")) {
      out.push("  ".repeat(depth) + t);
    } else {
      out.push("  ".repeat(depth) + t);
      depth++;
    }
  }
  return out.join("\n");
}

const isForm = (contentType: string, body: string): boolean => /x-www-form-urlencoded/i.test(contentType) || (!contentType && /^[^\s=&]+=/.test(body));

/** Readable body: JSON indented, form bodies url-decoded with indented XML values, anything else unchanged. */
export function prettyBody(body: string, contentType = ""): string {
  if (/json/i.test(contentType)) {
    try {
      return JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      return body;
    }
  }
  if (isForm(contentType, body)) {
    return body
      .split("&")
      .map((pair) => {
        const eq = pair.indexOf("=");
        const key = safeDecode(eq < 0 ? pair : pair.slice(0, eq));
        const value = eq < 0 ? "" : safeDecode(pair.slice(eq + 1));
        return value.trimStart().startsWith("<") ? `${key}=\n${indentXml(value.trim())}` : `${key}=${value}`;
      })
      .join("\n");
  }
  return body;
}

/** One slice of a body (or only the lines matching `grep`, 2 lines of context), with how to read the rest. */
export function sliceBody(label: string, body: string, note: string, offset: number, limit: number, grep?: string): string {
  if (grep) {
    const lines = body.split("\n");
    const needle = grep.toLowerCase();
    const keep = new Set<number>();
    lines.forEach((l, i) => {
      if (l.toLowerCase().includes(needle)) for (let k = Math.max(i - GREP_CONTEXT, 0); k <= Math.min(i + GREP_CONTEXT, lines.length - 1); k++) keep.add(k);
    });
    if (!keep.size) return `${label}${note}: no line contains "${grep}" (${lines.length} lines, ${body.length} chars).`;
    const out: string[] = [];
    let prev = -2;
    for (const i of [...keep].sort((x, y) => x - y)) {
      if (i !== prev + 1) out.push("--");
      const line = lines[i]!;
      out.push(`${i + 1}: ${line.length > GREP_LINE_CUT ? `${line.slice(0, GREP_LINE_CUT)}...` : line}`);
      prev = i;
    }
    return `${label}${note}, lines matching "${grep}" (line numbers):\n${out.join("\n")}`;
  }
  const start = Math.min(Math.max(offset, 0), body.length);
  const size = Math.min(Math.max(limit, 1), BODY_SLICE_MAX);
  const end = Math.min(start + size, body.length);
  const tail = end < body.length ? `\n... [${label.toLowerCase()} chars ${start}-${end} of ${body.length}] pass bodyOffset=${end} (bodyLimit up to ${BODY_SLICE_MAX}) for the next part, or grep=<text> for matching lines` : "";
  return `${label}${note}:\n${body.slice(start, end)}${tail}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `yyyy-mm-dd-hh-mm-ss` in local time. */
export function stamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}
