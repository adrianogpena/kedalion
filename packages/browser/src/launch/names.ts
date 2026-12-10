import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Sanitised file name (`_` for forbidden chars, GUID for `.`/`..`/empty). */
export function sanitiseFileName(name: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_");
  return clean === "" || clean === "." || clean === ".." ? randomUUID() : clean;
}

/** `<dir>/<name>` with ` (n)` before the extension on a clash; never outside `dir`. */
export function uniquePath(dir: string, name: string): string {
  const safe = sanitiseFileName(name);
  const dot = safe.lastIndexOf(".");
  const base = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : "";
  for (let n = 0; ; n++) {
    const p = join(dir, n === 0 ? safe : `${base} (${n})${ext}`);
    if (!existsSync(p)) return p;
  }
}
