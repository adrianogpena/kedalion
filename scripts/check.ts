import { readdirSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dir, "checks");
const files = readdirSync(dir).filter((f) => f.endsWith(".ts")).sort();
let failed = false;
for (const f of files) {
  console.log(`check: ${f.replace(/\.ts$/, "")}`);
  const p = Bun.spawnSync(["bun", join(dir, f)], { stdout: "inherit", stderr: "inherit" });
  if (p.exitCode !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
