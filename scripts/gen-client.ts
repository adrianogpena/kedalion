import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GENERATED_CLIENT, buildManifest, createRegistry, discoverModules, renderClient } from "../packages/core/src/registry";

const root = join(import.meta.dir, "..");
const registry = createRegistry(await discoverModules(root));
const file = join(root, GENERATED_CLIENT);
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, renderClient(buildManifest(registry)));
console.log(`wrote ${GENERATED_CLIENT}`);
