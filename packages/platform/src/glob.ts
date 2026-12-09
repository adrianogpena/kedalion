import { readdir } from "node:fs/promises";
import { join } from "node:path";

/*
 * Glob grammar (explorer.md § Settings): `**` any number of segments, `*` any characters inside one segment,
 * `?` one character; `/` separates; no braces or classes; case-insensitive on Windows and macOS, exact elsewhere;
 * a match on a folder hides its whole subtree; a pattern without `/` matches a name at any depth.
 */

export interface GlobOptions {
  ignoreCase?: boolean;
}

const segmentRe = (seg: string, ignoreCase: boolean): RegExp => {
  let src = "";
  for (const ch of seg) src += ch === "*" ? "[^/]*" : ch === "?" ? "[^/]" : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${src}$`, ignoreCase ? "i" : "");
};

function matchSegments(pat: (RegExp | null)[], pi: number, parts: string[], si: number): boolean {
  while (pi < pat.length) {
    const p = pat[pi]!;
    if (p === null) {
      while (pat[pi + 1] === null) pi++;
      if (pi + 1 === pat.length) return true;
      for (let k = si; k <= parts.length; k++) if (matchSegments(pat, pi + 1, parts, k)) return true;
      return false;
    }
    if (si >= parts.length || !p.test(parts[si]!)) return false;
    pi++;
    si++;
  }
  return si === parts.length;
}

/** True when the project-relative path `rel` (forward slashes) matches `pattern`. */
export function globMatch(pattern: string, rel: string, opts: GlobOptions = {}): boolean {
  let pat = pattern.replace(/\\/g, "/").replace(/\/+$/, "");
  if (pat.startsWith("/")) pat = pat.slice(1);
  else if (!pat.includes("/")) pat = `**/${pat}`;
  const ignoreCase = opts.ignoreCase ?? false;
  const compiled = pat.split("/").filter((s) => s !== "").map((s) => (s === "**" ? null : segmentRe(s, ignoreCase)));
  const parts = rel.replace(/\\/g, "/").split("/").filter((s) => s !== "");
  return matchSegments(compiled, 0, parts, 0);
}

/** Async iterator of paths under `cwd` (project-relative, forward slashes) that match; a matching folder is not entered. */
export async function* glob(pattern: string, cwd: string): AsyncGenerator<string> {
  const ignoreCase = process.platform === "win32" || process.platform === "darwin";
  async function* walk(rel: string): AsyncGenerator<string> {
    let entries;
    try {
      entries = await readdir(join(cwd, rel), { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      const hit = globMatch(pattern, path, { ignoreCase });
      if (hit) yield path;
      if (e.isDirectory() && !hit) yield* walk(path);
    }
  }
  yield* walk("");
}
