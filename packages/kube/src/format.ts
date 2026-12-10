import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { AppError } from "@kedalion/contract";
import { invalid } from "./validate";

/** Lines of `text` containing `needle` (case-insensitive) with `before`/`after` context lines, `--` between groups. */
export function grepLines(text: string, needle: string, before = 1, after = before): string {
  const lines = text.split("\n");
  const low = needle.toLowerCase();
  const keep = new Set<number>();
  lines.forEach((line, i) => {
    if (!line.toLowerCase().includes(low)) return;
    for (let j = Math.max(0, i - before); j <= Math.min(lines.length - 1, i + after); j++) keep.add(j);
  });
  const out: string[] = [];
  let last = -2;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i !== last + 1 && out.length) out.push("--");
    out.push(lines[i]!);
    last = i;
  }
  return out.join("\n");
}

/** The `saveTo` rule: absolute path, file must not exist. Call before the work. */
export async function checkSaveTo(path: string): Promise<void> {
  if (!isAbsolute(path)) throw invalid(`Pass an absolute path, not ${path}`);
  const exists = await stat(path).then(() => true, () => false);
  if (exists) throw invalid(`${path} already exists; pass a new path`);
}

/** Writes atomically (`.kd-tmp` + rename), creating parent folders. */
export async function saveFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.kd-tmp`;
  try {
    await writeFile(tmp, content);
    await rename(tmp, path);
  } catch (e) {
    throw new AppError("internal", "save_failed", `Could not write ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
