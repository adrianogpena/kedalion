import { describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations } from "../../src/ext/g5";
import { ingestSpool, runChecks, spoolDir } from "../../src/ext/g13";
import type { UsageSnapshot } from "../../src/types";

const fixture = join(import.meta.dir, "..", "..", "fixtures", "spool.jsonl");

function setup() {
  const db = openDb(":memory:");
  for (const m of agentsMigrations) m.up(db);
  const home = mkdtempSync(join(tmpdir(), "spool-"));
  const dir = spoolDir(home);
  mkdirSync(dir, { recursive: true });
  return { db, home, dir, done: () => rmSync(home, { recursive: true, force: true }) };
}

const snap = (): UsageSnapshot => ({
  thresholds: { context: { warn: 20, crit: 50 }, fiveHour: { warn: 50, crit: 80 }, sevenDay: { warn: 70, crit: 90 } },
  currency: "USD",
  fallbackRate: null,
  budgets: [],
  calibrations: [],
  otherUsage: [],
  planKinds: {},
  accounts: [
    { id: ".claude", label: "Main", email: "a@example.com" },
    { id: ".claude-work", label: "Work", email: "w@example.com" },
  ],
});

describe("ingestSpool", () => {
  test("the newest reported context window size per model is stored", () => {
    const s = setup();
    const rec = (ts: number, size: number) => JSON.stringify({ account: ".claude", claude_session_id: "s1", ts, seq: String(ts), model: { id: "claude-x", display_name: "X" }, context_window: { used_percentage: 10, context_window_size: size } });
    writeFileSync(join(s.dir, "spool-1.ingesting"), `${rec(2000, 400000)}\n${rec(1000, 1000000)}\n`);
    const r = ingestSpool(s.db, s.home, 3000);
    expect(r.latest[0]?.contextWindow).toBe(400000);
    expect(s.db.all("SELECT model, size FROM model_window")).toEqual([{ model: "claude-x", size: 400000 }]);
    s.done();
  });

  test("a leftover .ingesting file is ingested once and deleted; limit samples written on change", () => {
    const s = setup();
    copyFileSync(fixture, join(s.dir, "spool-1796900999000.ingesting"));
    const r = ingestSpool(s.db, s.home, 1796901000000);
    expect(readdirSync(s.dir)).toEqual([]);
    expect(r.latest.map((l) => l.claudeSessionId).sort()).toEqual(["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"]);
    const a = r.latest.find((l) => l.claudeSessionId.startsWith("1111"));
    expect(a).toMatchObject({ account: ".claude", model: "Sonnet 4", effort: "high", version: "2.1.0", contextPercent: 6.5, startupContextPercent: 6.5 });
    expect(r.launchMaps.map((m) => m.launchId).sort()).toEqual(["launch-a1", "launch-w1"]);
    const samples = s.db.all<{ window: string; percent: number }>("SELECT window, percent FROM usage_limit_sample WHERE account = '.claude' ORDER BY ts, window");
    expect(samples).toEqual([
      { window: "5h", percent: 40 },
      { window: "7d", percent: 20 },
      { window: "5h", percent: 85 },
      { window: "7d", percent: 21 },
    ]);
    const again = ingestSpool(s.db, s.home, 1796901001000);
    expect(again.latest).toEqual([]);
    expect(s.db.get<{ n: number }>("SELECT COUNT(*) n FROM usage_limit_sample")?.n).toBe(5);
    s.done();
  });

  test("spool.jsonl is renamed to spool-<unixms>.ingesting, a replay of the same records adds nothing", () => {
    const s = setup();
    copyFileSync(fixture, join(s.dir, "spool.jsonl"));
    ingestSpool(s.db, s.home, 1796901000000);
    expect(existsSync(join(s.dir, "spool.jsonl"))).toBe(false);
    const before = s.db.get<{ n: number }>("SELECT COUNT(*) n FROM usage_limit_sample")?.n;
    copyFileSync(fixture, join(s.dir, "spool.jsonl"));
    ingestSpool(s.db, s.home, 1796901002000);
    expect(s.db.get<{ n: number }>("SELECT COUNT(*) n FROM usage_limit_sample")?.n).toBe(before);
    s.done();
  });

  test("an entry that cannot be read is kept, the others are ingested", () => {
    const s = setup();
    mkdirSync(join(s.dir, "spool-1.ingesting"));
    copyFileSync(fixture, join(s.dir, "spool-2.ingesting"));
    expect(ingestSpool(s.db, s.home, 1796901000000).latest).toHaveLength(3);
    expect(readdirSync(s.dir)).toEqual(["spool-1.ingesting"]);
    s.done();
  });

  test("bad lines are skipped and a missing spool dir is empty", () => {
    const s = setup();
    writeFileSync(join(s.dir, "spool.jsonl"), 'not json\n{"account":"x"}\n');
    expect(ingestSpool(s.db, s.home, 1)).toEqual({ latest: [], launchMaps: [] });
    rmSync(s.dir, { recursive: true });
    expect(ingestSpool(s.db, s.home, 2)).toEqual({ latest: [], launchMaps: [] });
    s.done();
  });
});

describe("runChecks", () => {
  test("the 5h crossing posts one limit toast, not a second time", () => {
    const s = setup();
    copyFileSync(fixture, join(s.dir, "spool.jsonl"));
    ingestSpool(s.db, s.home, 1796901000000);
    const toasts = runChecks(s.db, snap(), 1796901000000);
    expect(toasts.map((t) => t.title)).toEqual(["5h limit at 85%"]);
    expect(toasts[0]?.kind).toBe("limit");
    expect(runChecks(s.db, snap(), 1796901001000)).toEqual([]);
    s.done();
  });
});
