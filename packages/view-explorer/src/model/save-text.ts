/** The text steps of loading and saving (explorer.md L208). */
import type { Eol } from "@kedalion/contract/explorer";

const BREAKS: Record<Eol, string> = { LF: "\n", CRLF: "\r\n", CR: "\r" };

/** `text` with every line break as `\n`, as the editor holds it. */
export const toEditor = (text: string): string => text.replace(/\r\n?/g, "\n");

function trimLine(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
  return end === line.length ? line : line.slice(0, end);
}

/** Editor text as it is written: trim (not Markdown), then the final newline, then the line breaks. An empty text stays empty. */
export function forSave(text: string, opts: { trim: boolean; finalNewline: boolean; markdown: boolean; eol: Eol }): string {
  let out = opts.trim && !opts.markdown ? text.split("\n").map(trimLine).join("\n") : text;
  if (opts.finalNewline && out !== "" && !out.endsWith("\n")) out += "\n";
  return opts.eol === "LF" ? out : out.replace(/\n/g, BREAKS[opts.eol]);
}

const encoder = new TextEncoder();

/** The size of `text` in bytes when written as UTF-8. */
export const utf8Size = (text: string): number => encoder.encode(text).length;
