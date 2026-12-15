import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "..", "..");
const dirs = ["app/web/src", "packages/ui/src", "packages/editor/src", "packages/xterm/src", "packages/view-dashboard/src", "packages/view-browser/src", "packages/view-explorer/src"];
const webPackages = new Set(["ui", "editor", "xterm", "nocturne", "lex", "strings", "view-dashboard", "view-browser", "view-explorer"]);
const contractRuntime = new Set(["terminal-protocol", "errors"]);

function walk(dir: string, out: string[]): void {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|js)$/.test(p) && !p.endsWith(".d.ts")) out.push(p);
  }
}

const importRe =
  /(?:^|\n)\s*(?:import|export)\s+(type\s+)?([^;'"]*?)\s*from\s*["']([^"']+)["']|(?:import|require)\(\s*["']([^"']+)["']\s*\)|(?:^|\n)\s*import\s+["']([^"']+)["']/g;

function allowed(spec: string): boolean {
  if (!spec.startsWith("@kedalion/")) return true;
  const [, pkg = "", ...rest] = spec.split("/");
  if (pkg === "contract") return contractRuntime.has(rest.join("/"));
  return webPackages.has(pkg);
}

const files: string[] = [];
for (const d of dirs) if (existsSync(join(root, d))) walk(join(root, d), files);

const errors: string[] = [];
for (const f of files) {
  const src = readFileSync(f, "utf8");
  const rel = relative(root, f).replaceAll("\\", "/");
  for (const m of src.matchAll(importRe)) {
    const spec = m[3] ?? m[4] ?? m[5] ?? "";
    if (m[1] !== undefined) continue;
    if (!allowed(spec)) errors.push(`${rel}: web code imports ${spec} at run time (use import type)`);
  }
}

if (errors.length) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
console.log("web-imports ok");
