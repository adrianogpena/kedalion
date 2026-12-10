import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations, createLaunchStore, createLifecycle } from "../../src/ext/g5";
import type { PidEntry } from "../../src/types";

function setup() {
  const db = openDb(":memory:");
  for (const m of agentsMigrations) m.up(db);
  const launches = createLaunchStore(db);
  return { launches, lc: createLifecycle({ launches, now: () => 0 }) };
}

const entry = (pid: number, sessionId: string, extra: Partial<PidEntry> = {}): PidEntry => ({
  pid, sessionId, cwd: "C:\\w", procStart: null, rawStatus: "idle", account: "a", file: "", keyFiles: [], ...extra,
});

describe("lifecycle binding", () => {
  test("binds by session id; a pid bound to another launch is skipped", () => {
    const { launches, lc } = setup();
    launches.insert({ id: "L1", account: "a", claudeSessionId: "s1", cwd: "C:\\w", startedAt: 0 });
    launches.insert({ id: "L2", account: "a", claudeSessionId: "s1", cwd: "C:\\w", startedAt: 0 });
    lc.bindByPid([entry(10, "s1")], 1000);
    expect(launches.get("L1")).toMatchObject({ pid: 10, claudeSessionId: "s1" });
    expect(launches.get("L2")!.pid).toBeNull();
    lc.bindByPid([entry(10, "s1"), entry(11, "s1")], 1000);
    expect(launches.get("L2")!.pid).toBe(11);
  });
  test("no entry yet stays unbound", () => {
    const { launches, lc } = setup();
    launches.insert({ id: "L1", account: "a", claudeSessionId: "s1", cwd: "C:\\w", startedAt: 0 });
    expect(lc.bindByPid([], 1000).adopted).toEqual([]);
    expect(launches.get("L1")!.pid).toBeNull();
  });
  test("resume binding by cwd and procStart after 30 s, not before, not after 120 s", () => {
    const start = 1_700_000_000_000;
    const filetime = String((BigInt(start + 5000) + 11_644_473_600_000n) * 10_000n);
    const e = entry(20, "new-id", { cwd: "c:/w/", procStart: filetime });
    for (const [now, bound] of [[start + 10_000, false], [start + 31_000, true], [start + 121_000, false]] as const) {
      const { launches, lc } = setup();
      launches.insert({ id: "L1", account: "a", claudeSessionId: "old", cwd: "C:\\w", startedAt: start });
      const { adopted } = lc.bindByPid([e], now);
      expect(launches.get("L1")!.pid).toBe(bound ? 20 : null);
      expect(adopted).toEqual(bound ? [{ launchId: "L1", from: "old", to: "new-id" }] : []);
      if (bound) expect(launches.get("L1")!.claudeSessionId).toBe("new-id");
    }
  });
  test("resume binding refuses early process, other cwd and a session run by another launch; earliest wins", () => {
    const start = 1_000_000;
    const { launches, lc } = setup();
    launches.insert({ id: "L1", account: "a", claudeSessionId: "old", cwd: "/w", startedAt: start });
    launches.insert({ id: "L2", account: "a", claudeSessionId: "other", cwd: "/z", startedAt: start });
    const es = [
      entry(1, "early", { cwd: "/w", procStart: String(start - 1) }),
      entry(2, "elsewhere", { cwd: "/q", procStart: String(start + 10) }),
      entry(3, "other", { cwd: "/w", procStart: String(start + 10) }),
      entry(4, "late", { cwd: "/w", procStart: String(start + 500) }),
      entry(5, "first", { cwd: "/w", procStart: String(start + 100) }),
      entry(6, "nostart", { cwd: "/w", procStart: null }),
    ];
    lc.bindByPid(es, start + 40_000);
    expect(launches.get("L1")!.pid).toBe(5);
    expect(launches.get("L2")!.pid).toBe(3);
  });
  test("/clear adopts the new session id", () => {
    const { launches, lc } = setup();
    launches.insert({ id: "L1", account: "a", claudeSessionId: "s1", cwd: "C:\\w", startedAt: 0 });
    lc.bindByPid([entry(10, "s1")], 1000);
    const { adopted } = lc.bindByPid([entry(10, "s2")], 2000);
    expect(adopted).toEqual([{ launchId: "L1", from: "s1", to: "s2" }]);
    expect(launches.get("L1")).toMatchObject({ claudeSessionId: "s2", pid: 10 });
    expect(lc.bindByPid([entry(10, "s2")], 3000).adopted).toEqual([]);
  });
  test("ended launches are ignored", () => {
    const { launches, lc } = setup();
    launches.insert({ id: "L1", account: "a", claudeSessionId: "s1", cwd: "C:\\w", startedAt: 0 });
    launches.end("L1", "stop", 5);
    lc.bindByPid([entry(10, "s1")], 1000);
    expect(launches.get("L1")!.pid).toBeNull();
  });
});

describe("lifecycle exit, restart, cwd", () => {
  test("onExit ends the launch; status clean vs not", () => {
    const { launches, lc } = setup();
    launches.insert({ id: "L1", account: "a", claudeSessionId: "s1", cwd: "/w", startedAt: 0 });
    launches.bind("L1", { claudeSessionId: "s1", pid: 4 });
    expect(lc.onExit("L1", 1, 50)).toEqual({ status: "exited", reason: "exit" });
    expect(launches.get("L1")).toMatchObject({ endedAt: 50, endReason: "exit", pid: null });
    expect(lc.onExit("L2", 0, 50).status).toBe("stopped");
    expect(lc.onExit("L3", null, 50).status).toBe("exited");
  });
  test("planRestart", () => {
    const { lc } = setup();
    expect(lc.planRestart({ known: false, external: false, sessionId: "s", hasTranscript: true }, "n")).toEqual({ ok: false, error: "unknownSession" });
    expect(lc.planRestart({ known: true, external: true, sessionId: "s", hasTranscript: true }, "n")).toEqual({ ok: false, error: "external" });
    expect(lc.planRestart({ known: true, external: false, sessionId: "s", hasTranscript: true }, "n")).toEqual({ ok: true, sessionId: "s", resume: true });
    expect(lc.planRestart({ known: true, external: false, sessionId: "s", hasTranscript: false }, "n")).toEqual({ ok: true, sessionId: "n", resume: false });
  });
  test("cwdProblem", () => {
    const { lc } = setup();
    const dir = mkdtempSync(join(tmpdir(), "cwd-"));
    expect(lc.cwdProblem(dir)).toBeNull();
    expect(lc.cwdProblem(join(dir, "nope"))).toEqual({ error: "cwdMissing", cwd: join(dir, "nope") });
  });
});
