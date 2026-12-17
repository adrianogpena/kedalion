import { dataHome, defaultHome } from "./install/env";
import { realPorts } from "./install/real-ports";
import { runUninstall } from "./install/uninstall";

/** `bun run uninstall-app [--register]`: puts back the Claude statuslines and what `install-app` recorded in the manifest. */
export async function main(argv: string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  try {
    return await runUninstall({
      platform: process.platform,
      home: dataHome(env),
      defaultHome: defaultHome(),
      register: argv.includes("--register"),
      ports: realPorts(),
      log: (line) => console.log(line),
    });
  } catch (err) {
    console.error(`uninstall-app failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
