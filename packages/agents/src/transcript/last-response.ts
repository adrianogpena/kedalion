import { readFileSync, statSync } from "node:fs";
import { readRange } from "./util";

/** Text of the last assistant entry with non-empty text (text blocks joined by a blank line; thinking and tool use ignored). */
export function lastResponseText(jsonl: string): string | null {
  const lines = jsonl.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"assistant"')) continue;
    try {
      const e = JSON.parse(line);
      if (e?.type !== "assistant") continue;
      const content = e.message?.content;
      const text = (
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content.filter((b: { type?: string; text?: unknown }) => b?.type === "text" && typeof b.text === "string").map((b: { text: string }) => b.text).join("\n\n")
            : ""
      ).trim();
      if (text) return text;
    } catch {
      // partial line
    }
  }
  return null;
}

const WINDOW = 1024 * 1024;

export function lastResponse(file: string): string | null {
  try {
    const size = statSync(file).size;
    if (size > WINDOW) {
      const start = size - WINDOW;
      const part = lastResponseText(readRange(file, start, WINDOW).replace(/^[^\n]*\n/, ""));
      if (part) return part;
    }
    return lastResponseText(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
