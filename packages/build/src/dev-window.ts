import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildWebCli, watchWeb } from "./web";

export const DEV_PORT = "27611";

/** The env of `bun run dev:window`: a scratch home and port unless the caller set them. */
export function devWindowEnv(env: NodeJS.ProcessEnv, home: string = homedir()): NodeJS.ProcessEnv {
  return {
    ...env,
    KEDALION_HOME: env.KEDALION_HOME || join(home, ".kedalion-dev"),
    KEDALION_PORT: env.KEDALION_PORT || DEV_PORT,
    KEDALION_DEV_WINDOW: "1",
  };
}

/** The argv: the server in this console with a window (no `--no-open`). */
export function devWindowArgs(entry: string, argv: string[]): string[] {
  const extra = ["--dev", "--foreground"].filter((f) => !argv.includes(f));
  return [entry, ...extra, ...argv];
}

/** `bun run dev:window`: build, rebuild on change (the open window reloads itself), run the app against `~/.kedalion-dev`. */
export async function main(argv: string[], root: string, bun: string = process.execPath): Promise<number> {
  if ((await buildWebCli(root)) !== 0) return 1;
  const stop = watchWeb(root);
  const child = spawn(bun, devWindowArgs(join(root, "app", "server", "main.ts"), argv), {
    stdio: "inherit",
    env: devWindowEnv(process.env),
  });
  return new Promise<number>((resolve) => {
    child.on("exit", (code) => {
      stop();
      resolve(code ?? 1);
    });
  });
}

if (import.meta.main) process.exit(await main(process.argv.slice(2), join(import.meta.dir, "..", "..", "..")));
