import { spawn } from "node:child_process";
import { join } from "node:path";
import { buildWebCli, watchWeb } from "./web";

/** The argv of `bun run dev`: `bun --watch app/server/main.ts --dev --no-open ...args`. */
export function devArgs(entry: string, argv: string[]): string[] {
  const extra = ["--dev", "--no-open"].filter((f) => !argv.includes(f));
  return ["--watch", entry, ...extra, ...argv];
}

/** Builds the web bundle, rebuilds it on change and runs the server with `--watch`. */
export async function main(argv: string[], root: string, bun: string = process.execPath): Promise<number> {
  if ((await buildWebCli(root)) !== 0) return 1;
  const stop = watchWeb(root);
  const child = spawn(bun, devArgs(join(root, "app", "server", "main.ts"), argv), { stdio: "inherit" });
  return new Promise<number>((resolve) => {
    child.on("exit", (code) => {
      stop();
      resolve(code ?? 1);
    });
  });
}

if (import.meta.main) process.exit(await main(process.argv.slice(2), join(import.meta.dir, "..", "..", "..")));
