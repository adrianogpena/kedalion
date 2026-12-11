import { isHttpUrl } from "../ext/g3";

export interface LineItem {
  label: string;
  url: string;
}

/**
 * `label | url` per line (split at the last `|`); blank lines, `#` comments and non-http(s) URLs are skipped; a bare URL labels itself.
 * With `templates`, a URL starting with `{{` is kept too (the `http` module resolves it).
 */
export function parseLinks(text: string, max = Infinity, templates = false): LineItem[] {
  const out: LineItem[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const bar = line.lastIndexOf("|");
    const url = (bar < 0 ? line : line.slice(bar + 1)).trim();
    if (!isHttpUrl(url) && !(templates && url.startsWith("{{"))) continue;
    const label = bar < 0 ? "" : line.slice(0, bar).trim();
    out.push({ label: label || url, url });
    if (out.length >= max) break;
  }
  return out;
}

/** `Name: value` per line; lines without a valid name are skipped. */
export function parseHeaderLines(text: string): [string, string][] {
  const out: [string, string][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const at = raw.indexOf(":");
    if (at <= 0) continue;
    const name = raw.slice(0, at).trim();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) continue;
    out.push([name, raw.slice(at + 1).trim()]);
  }
  return out;
}
