import { statSync } from "node:fs";
import { delimiter, extname, join } from "node:path";

export interface WhichOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
}

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** First match for `name` on PATH; Windows: PATHEXT, `.exe` before `.cmd`. Null when none. */
export function which(name: string, opts: WhichOptions = {}): string | null {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const win = platform === "win32";
  const pathVar = (win ? (env.Path ?? env.PATH) : env.PATH) ?? "";
  const dirs = pathVar.split(win ? ";" : delimiter).filter(Boolean);
  let exts = [""];
  if (win) {
    const listed = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => e.toLowerCase());
    const rank = (e: string) => (e === ".exe" ? 0 : e === ".cmd" ? 1 : 2);
    const sorted = [...listed].sort((a, b) => rank(a) - rank(b));
    exts = extname(name) && listed.includes(extname(name).toLowerCase()) ? ["", ...sorted] : sorted;
  }
  if (/[\\/]/.test(name)) return exts.map((e) => name + e).find(isFile) ?? null;
  for (const dir of dirs) {
    for (const e of exts) {
      const candidate = join(dir, name + e);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}
