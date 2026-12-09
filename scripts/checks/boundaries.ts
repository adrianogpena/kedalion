import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "..", "..");
const banned = [
  "view-workbench",
  "view-rest",
  "view-terminal",
  "view-git",
  "server-core",
  "server-mods",
  "shell",
].map((n) => `@kedalion/${n}`);
const bannedNames = ["withWorkbenchDefaults", "WorkbenchDoc", "WorkbenchSettings"];

function walk(dir: string, out: string[]): void {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts")) out.push(p);
  }
}

const files: string[] = [];
walk(join(root, "packages"), files);

const importRe = /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?([^;'"]*?)\s*from\s*["']([^"']+)["']|(?:import|require)\(\s*["']([^"']+)["']\s*\)|(?:^|\n)\s*import\s+["']([^"']+)["']/g;

const errors: string[] = [];
for (const f of files) {
  const src = readFileSync(f, "utf8");
  const rel = relative(root, f).replaceAll("\\", "/");
  for (const m of src.matchAll(importRe)) {
    const clause = m[1] ?? "";
    const spec = m[2] ?? m[3] ?? m[4] ?? "";
    if (banned.some((b) => spec === b || spec.startsWith(`${b}/`))) errors.push(`${rel}: imports removed package ${spec}`);
    if (/(^|\/)app(\/|$)/.test(spec) && (spec.startsWith(".") || spec.startsWith("@kedalion/app"))) {
      if (spec.startsWith("@kedalion/app") || /(^|\/)app(\/|$)/.test(spec)) errors.push(`${rel}: imports app/ (${spec})`);
    }
    for (const n of bannedNames) {
      if (new RegExp(`\\b${n}\\b`).test(clause)) errors.push(`${rel}: imports removed name ${n}`);
    }
  }
}

if (errors.length) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
console.log("boundaries ok");
