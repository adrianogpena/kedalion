import { join } from "node:path";
import { conhostPath, dataHome, defaultHome, desktopDir, startMenuDir } from "./install/env";
import { runInstall } from "./install/install";
import { realPorts } from "./install/real-ports";

/** `bun run install-app [--register]`: shortcuts, the `kedalion://` key and the toast registration. */
export async function main(argv: string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  try {
    return await runInstall({
      platform: process.platform,
      home: dataHome(env),
      defaultHome: defaultHome(),
      register: argv.includes("--register"),
      root: join(import.meta.dir, "..", "..", ".."),
      bun: process.execPath,
      icon: join(import.meta.dir, "..", "..", "..", "app", "assets", "kedalion.ico"),
      conhost: conhostPath(env),
      startMenuDir: startMenuDir(env),
      desktopDir: desktopDir(env),
      ports: realPorts(),
      log: (line) => console.log(line),
    });
  } catch (err) {
    console.error(`install-app failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
