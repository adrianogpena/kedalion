// g4: core's PlatformPort assembled from the platform package files.
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PlatformPort } from "@kedalion/core/ports";
import { startEndOfSession } from "@kedalion/platform/end-of-session";
import { restrict } from "@kedalion/platform/fileperms";
import { readJsonSync } from "@kedalion/platform/json-file";
import { downloads } from "@kedalion/platform/paths";
import { processAlive } from "@kedalion/platform/process";
import { serve } from "@kedalion/platform/serve";
import { showError } from "@kedalion/platform/show-error";
import { createVault } from "@kedalion/platform/vault";

/** Synchronous atomic write (temp beside the file, rename over it); `instance.json` must exist before `fileperms` runs. */
function writeJsonSync(file: string, value: unknown, opts?: { mode?: number }): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}.kd-tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, opts?.mode === undefined ? undefined : { mode: opts.mode });
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export function createPlatformPort(home: string): PlatformPort {
  return {
    paths: { appHome: home, downloads: downloads() },
    serve(opts) {
      const server = serve({
        port: opts.port,
        fetch: opts.fetch as never,
        websocket: opts.websocket as never,
        idleTimeout: 0,
      });
      return { port: Number(server.port), stop: () => void server.stop(true) };
    },
    json: {
      read: (file, accept) => readJsonSync(file, accept),
      write: writeJsonSync,
    },
    processAlive,
    showError,
    fileperms: { restrict: (file) => restrict(file) },
    vault: createVault({ home }),
    endOfSession(handler) {
      startEndOfSession({
        async query() {},
        end(confirmed) {
          if (confirmed) handler();
        },
      });
    },
  };
}
