import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const allowed = [
  /^@codemirror\//,
  /^@lezer\//,
  /^codemirror$/,
  /^@xterm\//,
  /^mermaid$/,
  /^marked$/,
  /^oracledb$/,
  /^zod$/,
  /^webview-bun$/,
  /^@milkdown\//,
  /^pdfjs-dist$/,
  /^7z-wasm$/,
  /^dompurify$/,
  /^re2js$/,
  /^@fontsource\/geist-mono$/,
  /^@kedalion\//,
];

const manifests = [join(root, "package.json")];
const pkgs = join(root, "packages");
if (existsSync(pkgs)) {
  for (const e of readdirSync(pkgs)) {
    const m = join(pkgs, e, "package.json");
    if (existsSync(m)) manifests.push(m);
  }
}
const appManifest = join(root, "app", "package.json");
if (existsSync(appManifest)) manifests.push(appManifest);

const errors: string[] = [];
for (const m of manifests) {
  const json = JSON.parse(readFileSync(m, "utf8")) as Record<string, Record<string, string> | undefined>;
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    for (const name of Object.keys(json[field] ?? {})) {
      if (!allowed.some((r) => r.test(name))) errors.push(`${m.slice(root.length + 1)}: unlisted runtime dependency ${name}`);
    }
  }
}

if (errors.length) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
console.log("deps ok");
