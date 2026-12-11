import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineModule, type ConfirmQuestion, type ConfirmResult } from "@kedalion/core";
import { createFakeShellHost, type FakeShellHost } from "@kedalion/platform/shell-host-fake";
import { openDb } from "@kedalion/platform/sqlite";
import { appModules } from "../../server/compose";
import { createPlatformPort } from "../../server/platform-port";
import { run, type RunResult } from "../../server/run";
import type { App, AppFlags } from "../../server/types";

export const root = join(import.meta.dir, "..", "..", "..");

export const guard: { text: string | undefined } = { text: undefined };
const guardModule = defineModule({ id: "guardtest", quitGuard: () => guard.text });

export interface Started {
  app: App;
  result: RunResult;
  shell: FakeShellHost;
  exits: number[];
  toasts: Array<{ title: string; body?: string }>;
  asked: ConfirmQuestion[];
}

export interface StartOptions {
  flags?: AppFlags;
  answer?: (q: ConfirmQuestion) => ConfirmResult;
}

export function tempHome(): { home: string; remove(): void } {
  const home = mkdtempSync(join(tmpdir(), "kd-integration-"));
  return {
    home,
    remove() {
      try {
        rmSync(home, { recursive: true, force: true, maxRetries: 5 });
      } catch {}
    },
  };
}

/** One whole start over `home`: real modules, real store and server on a spare port, fake window host and desktop. */
export async function start(home: string, options: StartOptions = {}): Promise<Started> {
  const shell = createFakeShellHost();
  const exits: number[] = [];
  const toasts: Array<{ title: string; body?: string }> = [];
  const asked: ConfirmQuestion[] = [];
  let app: App | undefined;
  const result = await run(
    {
      home,
      flags: { port: 0, ...options.flags },
      root,
      modules: [...appModules().map((m) => ({ ...m, tools: m.tools.map((t) => ({ ...t, quitGuard: undefined })) })), guardModule],
      platform: { ...createPlatformPort(home), showError() {} },
      desktop: { openExternal() {}, toast: (t) => void toasts.push(t) },
      exit: (code) => void exits.push(code),
      print() {},
    },
    shell,
    {
      onApp(a) {
        app = a;
        a.confirm.ask = async (q) => {
          asked.push(q);
          return options.answer ? options.answer(q) : { ok: true };
        };
      },
    },
  );
  return { app: app!, result, shell, exits, toasts, asked };
}

/** What a crash leaves: nothing of the clean-close steps ran. */
export async function crashStop(s: Started): Promise<void> {
  await s.app.quitModules();
  if (s.result.boot.status === "started") s.result.boot.listener.close();
  s.app.exit(0);
}

export function readState(home: string): Record<string, string> {
  const db = openDb(join(home, "kedalion.db"));
  try {
    return Object.fromEntries(db.all<{ key: string; value: string }>("select key, value from app_state").map((r) => [r.key, r.value]));
  } finally {
    db.close();
  }
}

export function decisionOf(s: Started): string {
  return s.result.boot.status === "started" ? s.result.boot.decision : s.result.boot.status;
}

export function stepsOf(s: Started): string[] {
  return s.result.boot.steps;
}
