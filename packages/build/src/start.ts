import { spawn, spawnSync, type SpawnOptions } from "node:child_process";
import { join } from "node:path";

/** Flags that keep the app in this console: logs, the printed launch URL, the smoke report, the help text. */
export const FOREGROUND_FLAGS = ["--foreground", "--smoke", "--no-open", "--dev", "--help", "-h"];

export type StartMode = "foreground" | "detached";

export function startMode(argv: string[]): StartMode {
  return argv.some((a) => FOREGROUND_FLAGS.includes(a)) ? "foreground" : "detached";
}

export interface StartDeps {
  bun: string;
  entry: string;
  /** Runs the entry in this console and resolves with its exit code. */
  runForeground(bun: string, args: string[]): number;
  /** Starts the entry detached and hidden; does not wait. */
  runDetached(bun: string, args: string[]): void;
}

export function realDeps(root: string): StartDeps {
  return {
    bun: process.execPath,
    entry: join(root, "app", "server", "main.ts"),
    runForeground(bun, args) {
      const r = spawnSync(bun, args, { stdio: "inherit", windowsHide: false });
      return r.status ?? 1;
    },
    runDetached(bun, args) {
      const options: SpawnOptions = { detached: true, stdio: "ignore", windowsHide: true };
      spawn(bun, args, options).unref();
    },
  };
}

/** `bun start [options]`: detached and hidden by default, in this console with the flags above. */
export function main(argv: string[], deps: StartDeps): number {
  const args = [deps.entry, ...argv];
  if (startMode(argv) === "foreground") return deps.runForeground(deps.bun, args);
  deps.runDetached(deps.bun, args);
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2), realDeps(join(import.meta.dir, "..", "..", ".."))));
