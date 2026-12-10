import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestModuleContext, type TestModuleContext } from "@kedalion/core/testing";
import { runScan } from "../../src/ext/g12";
import { agentsMigrations } from "../../src/ext/g5";
import type { Indexer } from "../../src/indexer/controller";
import type { MainToWorker, WorkerToMain } from "../../src/types";

export function fakeIndexer(mctx: TestModuleContext) {
  const listeners = new Set<(m: WorkerToMain) => void>();
  const posted: MainToWorker[] = [];
  let init: Extract<MainToWorker, { type: "init" }> | undefined;
  const emit = (m: WorkerToMain) => {
    for (const l of [...listeners]) l(m);
  };
  const indexer: Indexer = {
    start(i) {
      init = i;
      queueMicrotask(() => emit({ type: "ready" }));
    },
    post(m) {
      posted.push(m);
      if (m.type === "scan" || m.type === "reconcile") {
        void (async () => {
          await runScan(mctx.db, {
            accounts: init?.accounts ?? [],
            projects: mctx.db.all<{ path: string }>("SELECT path FROM agents_project"),
            quick: false,
            now: Date.now,
          });
          emit({ type: "changed", topic: "sessions" });
          emit({ type: "scanComplete" });
        })();
      } else if (m.type === "flush") queueMicrotask(() => emit({ type: "flushed" }));
    },
    onMessage(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    down: () => false,
    stop: async () => {},
  };
  return { indexer, emit, posted };
}

export interface Env {
  mctx: TestModuleContext;
  userHome: string;
  kedalionHome: string;
  project: string;
  accountDir: string;
}

export function makeEnv(config: Record<string, unknown> = {}): Env {
  const root = mkdtempSync(join(tmpdir(), "agents-it-"));
  const userHome = join(root, "user");
  const kedalionHome = join(root, "kedalion");
  const project = join(root, "work", "proj");
  const accountDir = join(userHome, ".claude");
  mkdirSync(join(accountDir, "projects", "p"), { recursive: true });
  mkdirSync(join(accountDir, "sessions"), { recursive: true });
  mkdirSync(kedalionHome, { recursive: true });
  mkdirSync(project, { recursive: true });
  const mctx = createTestModuleContext({ home: kedalionHome, config });
  for (const m of agentsMigrations) m.up(mctx.db);
  return { mctx, userHome, kedalionHome, project, accountDir };
}

export function writeTranscript(env: Env, id: string, prompt: string, cwd = env.project): string {
  const file = join(env.accountDir, "projects", "p", `${id}.jsonl`);
  const lines = [
    { type: "user", cwd, gitBranch: "main", timestamp: "2026-12-10T10:00:00.000Z", message: { role: "user", content: prompt } },
    {
      type: "assistant",
      cwd,
      timestamp: "2026-12-10T10:00:05.000Z",
      message: { id: "m1", role: "assistant", model: "claude-sonnet-4-5", content: [{ type: "text", text: "done" }], usage: { input_tokens: 10, output_tokens: 5 } },
    },
  ];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return file;
}

export function writePid(env: Env, pid: number, sessionId: string, status: string, cwd = env.project): void {
  writeFileSync(join(env.accountDir, "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId, cwd, status }));
}

export const waitFor = async (cond: () => boolean, ms = 2000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};
