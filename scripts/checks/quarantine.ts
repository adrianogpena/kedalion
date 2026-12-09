import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "..", "..");
const banned = [/\bBun\./, /from\s*["']bun:/, /import\.meta\.dir\b/, /import\.meta\.main\b/, /webview-bun/];
const allowed = ["packages/platform/", "packages/build/"];

function walk(dir: string, out: string[]): void {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === "test") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
  }
}

const files: string[] = [];
walk(join(root, "packages"), files);

const errors: string[] = [];
for (const f of files) {
  const rel = relative(root, f).replaceAll("\\", "/");
  if (!rel.includes("/src/") || allowed.some((a) => rel.startsWith(a))) continue;
  const lines = readFileSync(f, "utf8").split("\n");
  lines.forEach((line, i) => {
    for (const re of banned) if (re.test(line)) errors.push(`${rel}:${i + 1}: ${re.source} outside platform/build`);
  });
}

if (errors.length) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
console.log("quarantine: ok");
