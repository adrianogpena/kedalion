import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations } from "../../src/ext/g5";
import { createWorkerCore, spoolDir } from "../../src/ext/g13";
import type { WorkerToMain } from "../../src/types";

test("limitSample inserts one row per window and dedups an unchanged one", () => {
  const root = mkdtempSync(join(tmpdir(), "kedalion-"));
  try {
    const home = join(root, "home");
    mkdirSync(spoolDir(home), { recursive: true });
    const dbFile = join(root, "k.db");
    const setup = openDb(dbFile);
    for (const m of agentsMigrations) m.up(setup);
    setup.close();

    const out: WorkerToMain[] = [];
    const core = createWorkerCore({ post: (m) => out.push(m), userHome: root, watch: () => () => {}, setTimer: () => () => {}, now: () => 5000 });
    core.handle({ type: "init", dbFile, home, accounts: [] });
    const samples = [
      { window: "5h" as const, percent: 40, resetsAt: 9000 },
      { window: "7d" as const, percent: 10, resetsAt: null },
    ];
    core.handle({ type: "limitSample", account: "a", ts: 1000, samples, email: "a@b.c" });
    core.handle({ type: "limitSample", account: "a", ts: 2000, samples, email: "a@b.c" });
    core.handle({ type: "limitSample", account: "a", ts: 3000, samples: [{ window: "5h", percent: 41, resetsAt: 9000 }], email: "a@b.c" });
    core.handle({ type: "stop" });

    const check = openDb(dbFile);
    const rows = check.all<{ ts: number; window: string; percent: number; email: string | null }>("SELECT ts, window, percent, email FROM usage_limit_sample ORDER BY ts, window");
    check.close();
    expect(rows).toEqual([
      { ts: 1000, window: "5h", percent: 40, email: "a@b.c" },
      { ts: 1000, window: "7d", percent: 10, email: "a@b.c" },
      { ts: 3000, window: "5h", percent: 41, email: "a@b.c" },
    ]);
    expect(out.filter((m) => m.type === "changed")).toHaveLength(2);
  } finally {
    if (root.startsWith(tmpdir())) rmSync(root, { recursive: true, force: true });
  }
});
