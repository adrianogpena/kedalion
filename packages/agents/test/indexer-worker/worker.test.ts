import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations } from "../../src/ext/g5";
import { createIndexer } from "../../src/ext/g12";
import { createWorkerCore, spoolDir } from "../../src/ext/g13";
import type { MainToWorker, UsageSnapshot, WorkerToMain } from "../../src/types";

const fixture = join(import.meta.dir, "..", "..", "fixtures", "spool.jsonl");
const line = (o: unknown) => JSON.stringify(o) + "\n";

const snap = (): UsageSnapshot => ({
  thresholds: { context: { warn: 20, crit: 50 }, fiveHour: { warn: 50, crit: 80 }, sevenDay: { warn: 70, crit: 90 } },
  currency: "USD",
  fallbackRate: null,
  budgets: [],
  calibrations: [],
  otherUsage: [],
  planKinds: {},
  accounts: [{ id: "a", label: "A", email: null }],
});

function tree(n: number) {
  const root = mkdtempSync(join(tmpdir(), "wk-"));
  const acc = join(root, "acc");
  const proj = join(acc, "projects", "C--proj");
  mkdirSync(proj, { recursive: true });
  for (let i = 0; i < n; i++) {
    const id = `${String(i).padStart(8, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
    writeFileSync(
      join(proj, `${id}.jsonl`),
      line({ type: "user", cwd: "C:\\proj", gitBranch: "VWDE-1", timestamp: "2026-12-01T10:00:00Z", message: { role: "user", content: "hi" } }) +
        line({ type: "assistant", timestamp: "2026-12-01T10:01:00Z", message: { id: `m${i}`, model: "claude-sonnet-4", usage: { input_tokens: 5, output_tokens: 1 } } }),
    );
  }
  const home = join(root, "home");
  mkdirSync(spoolDir(home), { recursive: true });
  const dbFile = join(root, "k.db");
  const db = openDb(dbFile);
  for (const m of agentsMigrations) m.up(db);
  db.close();
  return { root, acc, home, dbFile, done: () => rmSync(root, { recursive: true, force: true }) };
}

describe("worker core", () => {
  test("init ingests leftovers, scan posts scanComplete, snapshot posts the limit toast once, flush replies, backup replies", async () => {
    const t = tree(3);
    copyFileSync(fixture, join(spoolDir(t.home), "spool-1796900999000.ingesting"));
    const out: WorkerToMain[] = [];
    const core = createWorkerCore({ post: (m) => out.push(m), userHome: t.root, watch: () => () => {}, setTimer: () => () => {}, now: () => 1796901000000 });
    core.handle({ type: "init", dbFile: t.dbFile, home: t.home, accounts: [{ id: ".claude", dir: t.acc }] });
    expect(out.map((m) => m.type)).toContain("ready");
    expect(out.filter((m) => m.type === "launchMap")).toHaveLength(2);
    expect(out.find((m) => m.type === "statusline")).toBeTruthy();

    core.handle({ type: "scan", quick: false });
    await core.handle({ type: "flush" });
    expect(out.filter((m) => m.type === "scanComplete")).toHaveLength(1);
    expect(out.filter((m) => m.type === "changed").map((m) => (m as { topic: string }).topic)).toEqual(["sessions", "usage", "timesheet"]);

    const s = snap();
    s.accounts = [{ id: ".claude", label: "A", email: "a@example.com" }];
    core.handle({ type: "snapshot", snapshot: s });
    core.handle({ type: "snapshot", snapshot: s });
    const toasts = out.filter((m) => m.type === "toast");
    expect(toasts).toHaveLength(1);
    expect((toasts[0] as { toast: { title: string } }).toast.title).toBe("5h limit at 85%");

    await core.handle({ type: "flush" });
    expect(out.at(-1)).toEqual({ type: "flushed" });
    core.handle({ type: "backup" });
    expect(out.at(-1)?.type === "backupDone" || out.at(-1)?.type === "error").toBe(true);
    core.handle({ type: "stop" });
    t.done();
  });

  test("requests during a scan fold into one more", async () => {
    const t = tree(2);
    const out: WorkerToMain[] = [];
    const core = createWorkerCore({ post: (m) => out.push(m), userHome: t.root, watch: () => () => {}, setTimer: () => () => {} });
    core.handle({ type: "init", dbFile: t.dbFile, home: t.home, accounts: [{ id: "a", dir: t.acc }] });
    core.handle({ type: "scan", quick: false });
    core.handle({ type: "scan", quick: false });
    core.handle({ type: "scan", quick: false });
    await core.handle({ type: "flush" });
    expect(out.filter((m) => m.type === "scanComplete")).toHaveLength(2);
    core.handle({ type: "stop" });
    t.done();
  });
});

describe("real Worker", () => {
  test("a round trip on a temp db file ends in scanComplete with the rows written", async () => {
    const t = tree(3);
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = t.root;
    process.env.USERPROFILE = t.root;
    const indexer = createIndexer({});
    const seen: WorkerToMain[] = [];
    const waiters: { type: string; resolve: () => void }[] = [];
    indexer.onMessage((m) => {
      seen.push(m);
      for (const w of waiters.filter((x) => x.type === m.type)) w.resolve();
    });
    const until = (type: string) =>
      new Promise<void>((resolve, reject) => {
        if (seen.some((m) => m.type === type)) return resolve();
        waiters.push({ type, resolve });
        setTimeout(() => reject(new Error(`timeout waiting for ${type}: ${JSON.stringify(seen)}`)), 15000);
      });
    try {
      indexer.start({ type: "init", dbFile: t.dbFile, home: t.home, accounts: [{ id: "a", dir: t.acc }] } satisfies MainToWorker);
      await until("ready");
      indexer.post({ type: "scan", quick: false });
      await until("scanComplete");
      const db = openDb(t.dbFile);
      expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM session")?.n).toBe(3);
      expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM usage_message")?.n).toBe(3);
      expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM timesheet_slot WHERE source = 'claude'")?.n).toBe(6);
      db.close();
      expect(seen.some((m) => m.type === "error")).toBe(false);
    } finally {
      await indexer.stop();
      process.env.HOME = saved.HOME;
      process.env.USERPROFILE = saved.USERPROFILE;
      await new Promise((r) => setTimeout(r, 100));
      t.done();
    }
  });
});
