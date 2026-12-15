import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import * as en from "../../packages/strings/src/en";

const root = join(import.meta.dir, "..", "..");
const enFile = join(root, "packages/strings/src/en.ts");

function walk(dir: string, out: string[]): void {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(p) && p !== enFile) out.push(p);
  }
}

const files: string[] = [];
for (const d of ["packages", "app", "scripts"]) walk(join(root, d), files);

const importRe = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"@kedalion\/strings";?/g;
// export name -> chains read through it; a chain stops where the code takes the whole object or indexes it
const chains = new Map<string, string[][]>();
for (const f of files) {
  let src = readFileSync(f, "utf8");
  const aliases: [string, string][] = [];
  src = src.replace(importRe, (_, clause: string) => {
    for (const raw of clause.split(",").map((x) => x.trim()).filter(Boolean)) {
      const m = /^(?:type\s+)?(\w+)(?:\s+as\s+(\w+))?$/.exec(raw);
      if (m) aliases.push([m[1]!, m[2] ?? m[1]!]);
    }
    return "";
  });
  for (const [name, local] of aliases) {
    const re = new RegExp(`(?<![\\w$])(?<![^.]\\.)${local}\\b((?:\\??\\.[A-Za-z_]\\w*)*)`, "g");
    const list = chains.get(name) ?? [];
    for (const m of src.matchAll(re)) list.push(m[1]!.split(/\??\./).filter(Boolean));
    chains.set(name, list);
  }
}

const unused: string[] = [];
function visit(exportName: string, node: unknown, path: string[]): void {
  if (node && typeof node === "object" && !Array.isArray(node)) {
    for (const [k, v] of Object.entries(node)) visit(exportName, v, [...path, k]);
    return;
  }
  const used = (chains.get(exportName) ?? []).some((c) => c.slice(0, path.length).every((seg, i) => seg === path[i]));
  if (!used) unused.push(`${exportName}.${path.join(".")}`);
}
for (const [name, value] of Object.entries(en)) {
  if (!chains.has(name)) {
    unused.push(`${name} (export never imported)`);
    continue;
  }
  visit(name, value, []);
}

if (unused.length) {
  console.error(`strings: ${unused.length} unused key(s) in ${relative(root, enFile).replaceAll("\\", "/")}`);
  for (const u of unused) console.error(`  ${u}`);
  process.exit(1);
}
console.log("strings ok");
