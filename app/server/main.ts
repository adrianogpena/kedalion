// The process entry (`bun app/server/main.ts`, started by packages/build start.ts): job object, signals, the shell host, `run`.
// Spec: app.md L321-331; lifecycle.md L14-36.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createShellHost } from "@kedalion/platform/create-shell-host";
import { attachJobObject } from "@kedalion/platform/job-object";
import { appHome } from "@kedalion/platform/paths";
import { HELP, parseArgs, run } from "./run";
import type { App } from "./types";

const exitNow = (code: number): never => process.exit(code);

const parsed = parseArgs(process.argv.slice(2));
if (parsed.help) {
  console.log(HELP);
  exitNow(0);
}
if (parsed.error) {
  console.error(parsed.error);
  exitNow(1);
}

const flags = { ...parsed.flags };
let home = appHome(process.env);
if (flags.smoke && !process.env.KEDALION_HOME) {
  home = mkdtempSync(join(tmpdir(), "kedalion-smoke-"));
  if (flags.port === undefined && !process.env.KEDALION_PORT) flags.port = 0;
  process.on("exit", () => {
    try {
      rmSync(home, { recursive: true, force: true });
    } catch {}
  });
}

try {
  attachJobObject();
} catch (e) {
  console.error(`job object not attached: ${e instanceof Error ? e.message : String(e)}`);
}

const shell = createShellHost();
let app: App | undefined;
let signalled = false;
const onSignal = () => {
  if (!app?.host.quit) return exitNow(0);
  if (signalled) return;
  signalled = true;
  void app.host.quit("signal").finally(() => {
    signalled = false;
  });
};
for (const name of ["SIGINT", "SIGTERM", "SIGBREAK"] as const) process.on(name, onSignal);

try {
  const result = await run(
    { home, flags, root: fileURLToPath(new URL("../../", import.meta.url)) },
    shell,
    { crashLogging: true, onApp: (a) => void (app = a) },
  );
  if (result.exitCode !== undefined) exitNow(result.exitCode);
} catch (e) {
  const message = `Kedalion could not start: ${e instanceof Error ? e.message : String(e)}. Run bun install, then bun start.`;
  if (flags.foreground || flags.smoke || flags.noOpen || flags.dev) console.error(message);
  else shell.showError("Kedalion", message);
  exitNow(1);
}
