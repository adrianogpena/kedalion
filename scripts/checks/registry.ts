import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GENERATED_CLIENT, buildManifest, checkManifest, createRegistry, discoverModules } from "../../packages/core/src/registry";

const root = join(import.meta.dir, "..", "..");
const errors: string[] = [];
try {
  const manifest = buildManifest(createRegistry(await discoverModules(root)));
  const file = join(root, GENERATED_CLIENT);
  if (!existsSync(file)) errors.push(`${GENERATED_CLIENT} is missing; run bun scripts/gen-client.ts`);
  else errors.push(...checkManifest(manifest, readFileSync(file, "utf8")));
} catch (e) {
  errors.push(e instanceof Error ? e.message : String(e));
}

if (errors.length) {
  for (const e of errors) console.error(`registry: ${e}`);
  process.exit(1);
}
console.log("registry ok");
