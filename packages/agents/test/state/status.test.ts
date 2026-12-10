import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import {
  agentsMigrations, createSessionUserStore, createStatusTracker, detectScreenError, isCleanExit, mapRawStatus, scanPidFiles,
} from "../../src/ext/g5";

function setup() {
  const db = openDb(":memory:");
  for (const m of agentsMigrations) m.up(db);
  const su = createSessionUserStore(db);
  let t = 1000;
  const tracker = createStatusTracker({ sessionUser: su, now: () => t });
  return { su, tracker, tick: (n = 1000) => (t += n), now: () => t };
}

describe("status machine", () => {
  test("first sight is a baseline, running -> idle stamps done, acknowledge clears it", () => {
    const { su, tracker } = setup();
    expect(tracker.evaluate("s", { raw: "idle", live: true }, 1)).toBe("idle");
    expect(su.get("s")?.doneAt ?? null).toBeNull();
    expect(tracker.evaluate("s", { raw: "running", live: true }, 2)).toBe("running");
    expect(tracker.evaluate("s", { raw: "idle", live: true }, 3)).toBe("done");
    expect(su.get("s")!.doneAt).toBe(3);
    tracker.acknowledge("s");
    expect(tracker.evaluate("s", { raw: "idle", live: true }, 4)).toBe("idle");
    expect(tracker.evaluate("s", { raw: "running", live: true }, 5)).toBe("running");
    expect(su.get("s")!.doneAt).toBeNull();
  });
  test("needs-you, starting and agentsPending", () => {
    const { tracker } = setup();
    expect(tracker.evaluate("s", { raw: "needs-you", live: true }, 1)).toBe("needs-you");
    expect(tracker.evaluate("t", { raw: "starting", live: true }, 1)).toBe("starting");
    expect(tracker.evaluate("u", { raw: "idle", live: true, agentsPending: true }, 1)).toBe("running");
  });
  test("error: shows until running again, dismissal prevents re-error, forgotten when screen clears", () => {
    const { su, tracker } = setup();
    expect(tracker.evaluate("s", { raw: "idle", live: true, screenError: "429 rate limit" }, 5)).toBe("error");
    expect(su.get("s")!.errorAt).toBe(5);
    expect(tracker.evaluate("s", { raw: "idle", live: true, screenError: "429 rate limit" }, 6)).toBe("error");
    expect(su.get("s")!.errorAt).toBe(5);
    expect(tracker.evaluate("s", { raw: "running", live: true, screenError: "429 rate limit" }, 7)).toBe("running");
    expect(su.get("s")!.errorAt).toBeNull();
    expect(tracker.evaluate("s", { raw: "idle", live: true, screenError: "429 rate limit" }, 8)).toBe("done");
    expect(tracker.evaluate("s", { raw: "idle", live: true }, 9)).toBe("done");
    expect(tracker.evaluate("s", { raw: "idle", live: true, screenError: "429 rate limit" }, 10)).toBe("error");
  });
  test("starting launch with a screen error is error", () => {
    const { tracker } = setup();
    expect(tracker.evaluate("s", { raw: "starting", live: true, screenError: "Please run /login" }, 1)).toBe("error");
  });
  test("non-clean exit is exited and stamps error; clean exit goes offline", () => {
    const { su, tracker } = setup();
    su.stampDone("s", 1);
    expect(tracker.evaluate("s", { raw: "running", live: false, exitCode: 1 }, 10)).toBe("exited");
    expect(su.get("s")).toMatchObject({ errorAt: 10, doneAt: null });
    expect(tracker.evaluate("s", { raw: "running", live: false, exitCode: 1 }, 11)).toBe("exited");
    expect(su.get("s")!.errorAt).toBe(10);
    expect(tracker.evaluate("n", { raw: "running", live: false, exitCode: null }, 10)).toBe("exited");
    expect(tracker.evaluate("c", { raw: "running", live: false, exitCode: 0 }, 10)).toBe("stopped");
    expect(tracker.evaluate("c", { raw: "running", live: false, exitCode: 1, userStopped: true }, 10)).toBe("stopped");
    expect(isCleanExit(130)).toBe(true);
    expect(isCleanExit(143)).toBe(true);
    expect(isCleanExit(3221225786)).toBe(true);
    expect(isCleanExit(null)).toBe(false);
    expect(isCleanExit(2)).toBe(false);
  });
  test("offline: unseen done -> done, unseen error -> exited, else stopped", () => {
    const { su, tracker } = setup();
    su.stampDone("d", 5);
    su.stampError("e", 6);
    expect(tracker.evaluate("d", { raw: "idle", live: false }, 10)).toBe("done");
    expect(tracker.evaluate("e", { raw: "idle", live: false }, 10)).toBe("exited");
    expect(tracker.evaluate("x", { raw: "idle", live: false }, 10)).toBe("stopped");
    tracker.acknowledge("d");
    tracker.acknowledge("e");
    expect(tracker.evaluate("d", { raw: "idle", live: false }, 11)).toBe("stopped");
    expect(tracker.evaluate("e", { raw: "idle", live: false }, 11)).toBe("stopped");
    tracker.markUnread("d");
    expect(tracker.evaluate("d", { raw: "idle", live: false }, 12)).toBe("done");
    tracker.markUnread("x");
    expect(su.get("x")!.doneAt).not.toBeNull();
  });
  test("markUnread is a no-op while running", () => {
    const { su, tracker } = setup();
    tracker.evaluate("s", { raw: "running", live: true }, 1);
    tracker.markUnread("s");
    expect(su.get("s")?.doneAt ?? null).toBeNull();
  });
  test("since and prune", () => {
    const { tracker, tick } = setup();
    expect(tracker.since("s", "running", 50)).toBe(50);
    tick();
    expect(tracker.since("s", "running", 99)).toBe(50);
    expect(tracker.since("s", "idle", 99)).toBe(2000);
    tracker.prune(new Set());
    expect(tracker.since("s", "idle", 7)).toBe(7);
  });
});

describe("screen errors", () => {
  test("kinds, newest wins, cut at 200, only last 25 lines", () => {
    expect(detectScreenError(["fine"])).toBeNull();
    expect(detectScreenError(["OAuth token has expired"])).toBe("OAuth token has expired");
    expect(detectScreenError(["API Error: 503", "", "  overloaded_error  "])).toBe("overloaded_error");
    expect(detectScreenError(["overloaded " + "x".repeat(300)])).toHaveLength(200);
    expect(detectScreenError(["Request failed 429 rate limit"])).not.toBeNull();
    expect(detectScreenError(["503 service unavailable"])).not.toBeNull();
    expect(detectScreenError(["overloaded", ...Array.from({ length: 25 }, () => "ok")])).toBeNull();
  });
});

describe("pid files", () => {
  test("live, stale with key files, ignored names", () => {
    const dir = mkdtempSync(join(tmpdir(), "pid-"));
    const sessions = join(dir, "sessions");
    mkdirSync(sessions);
    const w = (n: string, v: unknown) => writeFileSync(join(sessions, n), typeof v === "string" ? v : JSON.stringify(v));
    w("1.json", { sessionId: "a", cwd: "/w", status: "busy", procStart: "100" });
    w("2.json", { pid: 2, sessionId: "b", procStart: "100" });
    w("3.json", { sessionId: "c" });
    w("4.json", { sessionId: "d" });
    w("4.abc.key", "k");
    w("5.json", "not json");
    w("6.json", { cwd: "x" });
    w("1.abc.key", "k");
    const deps = {
      processAlive: (p: number) => p !== 4,
      processStartTime: (p: number) => (p === 1 ? "100" : p === 2 ? "999" : undefined),
    };
    const { live, stale } = scanPidFiles({ id: "acc", dir }, deps);
    expect(live.map((e) => e.sessionId)).toEqual(["a", "c"]);
    expect(live[0]).toMatchObject({ pid: 1, cwd: "/w", rawStatus: "busy", procStart: "100", account: "acc" });
    expect(live[0]!.keyFiles).toHaveLength(1);
    expect(stale.map((e) => e.pid)).toEqual([2, 4]);
    expect(stale[1]!.keyFiles[0]).toContain("4.abc.key");
    expect(scanPidFiles({ id: "x", dir: join(dir, "none") }, deps)).toEqual({ live: [], stale: [] });
  });
  test("mapRawStatus", () => {
    expect(mapRawStatus("busy")).toEqual({ status: "running", shellOnly: false });
    expect(mapRawStatus("waiting")).toEqual({ status: "needs-you", shellOnly: false });
    expect(mapRawStatus("shell")).toEqual({ status: "idle", shellOnly: true });
    expect(mapRawStatus(null)).toEqual({ status: "idle", shellOnly: false });
  });
});
