const FRONTMATTER = /^﻿?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

/** A leading YAML front matter block (`---` ... `---`): its full length and its YAML text; null if there is none. */
export function frontmatter(md: string): { length: number; yaml: string } | null {
  const m = FRONTMATTER.exec(md);
  return m ? { length: m[0].length, yaml: m[1] ?? "" } : null;
}

const unquote = (v: string): string => (/^(".*"|'.*')$/.test(v) ? v.slice(1, -1) : v);

/** Top-level `key: value` pairs of front matter YAML; nested lines and list items fold into their key's value. Null if no key is found. */
export function frontmatterEntries(yaml: string): [string, string][] | null {
  const entries: [string, string[]][] = [];
  for (const line of yaml.split(/\r?\n/)) {
    const m = /^([^\s#:-][^:]*?|-[^\s:][^:]*?):(?:\s+(.*))?$/.exec(line.trimEnd());
    if (m) {
      entries.push([m[1]!, m[2] && !/^[|>][+-]?$/.test(m[2]) ? [unquote(m[2].trim())] : []]);
    } else if (entries.length && line.trim() && !line.trim().startsWith("#")) {
      entries[entries.length - 1]![1].push(unquote(line.trim().replace(/^-\s+/, "")));
    }
  }
  if (!entries.length) return null;
  return entries.map(([k, v]) => [k, v.join(", ")]);
}

/** The front matter as a two-column table (built with textContent, so values are never parsed as HTML). */
export function frontmatterTable(entries: readonly [string, string][]): HTMLTableElement {
  const table = document.createElement("table");
  table.className = "md-frontmatter";
  const body = table.createTBody();
  for (const [key, value] of entries) {
    const row = body.insertRow();
    const th = document.createElement("th");
    th.scope = "row";
    th.textContent = key;
    row.append(th);
    row.insertCell().textContent = value;
  }
  return table;
}
