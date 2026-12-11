import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const pkg = join(import.meta.dir, "..", "..", "packages", "nocturne");
const src = join(pkg, "src");
const errors: string[] = [];

const listed: string[] = JSON.parse(readFileSync(join(pkg, "entries.json"), "utf8"));
const manifestPath = join(src, "manifest.json");

if (!existsSync(manifestPath)) {
  errors.push("packages/nocturne/src/manifest.json is missing: run bun scripts/sync-nocturne.ts");
} else {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { entries: string[]; js: string[] };
  const have = new Set(manifest.entries);
  for (const id of listed) if (!have.has(id)) errors.push(`entry "${id}" is listed in entries.json but not generated: run bun scripts/sync-nocturne.ts`);
  for (const id of manifest.js) {
    for (const f of [`${id}.js`, `${id}.d.ts`]) {
      if (!existsSync(join(src, f))) errors.push(`packages/nocturne/src/${f} is missing`);
    }
  }
  for (const f of ["nocturne.css", "sprite.js", "sprite.d.ts"]) {
    if (!existsSync(join(src, f))) errors.push(`packages/nocturne/src/${f} is missing`);
  }
}

if (errors.length) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
console.log("nocturne ok");
