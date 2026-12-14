import { describe, expect, test } from "bun:test";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations, createSessionUserStore, createStatusTracker } from "../../src/ext/g5";
import { mergeSessions } from "../../src/ext/g16";
import type { LaunchRow, PidEntry, SessionRow } from "../../src/types";

const cacheRow = (id: string, extra: Partial<SessionRow> = {}): SessionRow => ({
  id, account: "a", path: `/t/${id}.jsonl`, size: 1, mtime: 1000, offset: 0, title: null, customTitle: null, aiTitle: null,
  firstPrompt: "first prompt", promptKeys: [], cwd: "/w/p", gitBranch: null, project: null, model: "claude-sonnet-4-5", tokens: null,
  agentsPending: null, cacheState: null, ...extra,
});
const pid = (n: number, sessionId: string, extra: Partial<PidEntry> = {}): PidEntry => ({
  pid: n, sessionId, cwd: "/w/p", procStart: null, rawStatus: "busy", account: "a", file: `/s/${n}.json`, keyFiles: [], ...extra,
});

function run(over: Partial<Parameters<typeof mergeSessions>[0]> = {}) {
  const db = openDb(":memory:");
  for (const m of agentsMigrations) m.up(db);
  const sessionUser = createSessionUserStore(db);
  const tracker = createStatusTracker({ sessionUser, now: () => 5000 });
  return mergeSessions({
    now: 5000, activeAccount: "a", defaultAccount: "a", cache: [cacheRow("s1")], sessionUser, liveLaunches: [], allLaunches: [],
    pidLive: [], pidStale: [], ptyAlive: () => false, exits: new Map(), screenErrors: new Map(), latest: new Map(),
    accountLatest: () => undefined, facts: new Map(), projects: [{ key: "/w/p", name: "p" }], tracker, hidden: new Set(), ...over,
  });
}

describe("mergeSessions", () => {
  test("a cached session of a project is stopped; one outside every project is not listed", () => {
    const { rows } = run({ cache: [cacheRow("s1"), cacheRow("out", { cwd: "/elsewhere" })] });
    expect(rows.map((r) => [r.id, r.status, r.project, r.displayName])).toEqual([["s1", "stopped", "/w/p", "first prompt"]]);
  });

  test("an outside live pid is external; a launch with a pty and no pid is starting", () => {
    const outside = run({ pidLive: [pid(10, "s1")] });
    expect(outside.rows[0]).toMatchObject({ status: "running", external: true, live: true, launchId: null });
    const launch: LaunchRow = { id: "L1", account: "a", claudeSessionId: "s1", cwd: "/w/p", pid: null, startedAt: 4000, endedAt: null, endReason: null };
    const starting = run({ liveLaunches: [launch], allLaunches: [launch], ptyAlive: () => true });
    expect(starting.rows[0]).toMatchObject({ status: "starting", lifecycle: "starting", external: false, launchId: "L1" });
  });

  test("stale pid files without a live pid or pty make the session hanging", () => {
    const { rows, meta } = run({ pidStale: [pid(11, "s1")] });
    expect(rows[0]).toMatchObject({ hanging: true, status: "stopped" });
    expect(meta.get("s1")?.hanging).toBe(true);
  });

  test("a non-clean pty exit shows exited until the session runs again", () => {
    const exits = new Map([["s1", { code: 1, userStopped: false }]]);
    expect(run({ exits }).rows[0]).toMatchObject({ status: "exited", lifecycle: "exited", exitCode: 1 });
    expect(run({ exits: new Map([["s1", { code: 0, userStopped: false }]]) }).rows[0]).toMatchObject({ status: "stopped", exitCode: 0 });
    const again = new Map([["s1", { code: 1, userStopped: false }]]);
    expect(run({ exits: again, pidLive: [pid(10, "s1")] }).rows[0]!.status).toBe("running");
    expect(again.size).toBe(0);
  });

  test("a session with no cached transcript says so", () => {
    expect(run().rows[0]).toMatchObject({ hasTranscript: true });
    expect(run({ cache: [], pidLive: [pid(10, "s2")] }).rows[0]).toMatchObject({ hasTranscript: false });
  });

  test("hidden ids and other-account sessions", () => {
    expect(run({ hidden: new Set(["s1"]) }).rows).toEqual([]);
    expect(run({ activeAccount: "b" }).rows[0]).toMatchObject({ foreign: true });
  });
});
