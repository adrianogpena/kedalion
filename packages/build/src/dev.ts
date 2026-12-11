import { spawnSync } from "node:child_process";
import { join } from "node:path";

/** The argv of `bun run dev`: `bun --watch app/server/main.ts --dev --no-open ...args`. */
export function devArgs(entry: string, argv: string[]): string[] {
  const extra = ["--dev", "--no-open"].filter((f) => !argv.includes(f));
  return ["--watch", entry, ...extra, ...argv];
}

export function main(argv: string[], root: string, bun: string = process.execPath): number {
  const r = spawnSync(bun, devArgs(join(root, "app", "server", "main.ts"), argv), { stdio: "inherit" });
  return r.status ?? 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2), join(import.meta.dir, "..", "..", "..")));
