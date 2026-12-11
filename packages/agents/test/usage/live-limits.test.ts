import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Timers } from "../../src/runtime/timers";
import type { MainToWorker } from "../../src/types";
import { createLiveLimits, LIVE_LIMITS_BACKOFF_MS, LIVE_LIMITS_MS, windowsOf } from "../../src/usage/live-limits";

let base = "";
afterEach(() => {
  if (base && base.startsWith(tmpdir())) rmSync(base, { recursive: true, force: true });
  base = "";
});

function setup() {
  base = mkdtempSync(join(tmpdir(), "kedalion-"));
  const acc = join(base, ".claude");
  mkdirSync(acc);
  writeFileSync(join(acc, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "t", expiresAt: Date.now() + 1e9 } }));
  return { acc, usage: join(base, "usage") };
}

const body = (extra: object = {}) => JSON.stringify({ limits: [{ kind: "session", percent: 55, resets_at: "2030-01-01T00:00:00Z" }, { kind: "weekly_all", percent: 12 }], ...extra });

test("windowsOf maps session to 5h and keeps the highest weekly window", () => {
  const w = windowsOf({ limits: [{ kind: "session", percent: 40, resets_at: "2030-01-01T00:00:00Z" }, { kind: "weekly_all", percent: 10 }, { kind: "weekly_scoped", percent: 30 }] });
  expect(w.five_hour).toEqual({ used_percentage: 40, resets_at: 1893456000 });
  expect(w.seven_day?.used_percentage).toBe(30);
  expect(windowsOf({ five_hour: { utilization: 7 }, seven_day: { utilization: 3 } }).seven_day?.used_percentage).toBe(3);
});

test("poll writes _live.json, posts a limitSample and backs off after a 429 until it expires", async () => {
  const { acc, usage } = setup();
  let clock = 1_000_000;
  let status = 200;
  let calls = 0;
  const posts: MainToWorker[] = [];
  const fetchFake = (async () => (calls++, status === 200 ? new Response(body()) : new Response("", { status }))) as unknown as typeof fetch;
  const live = createLiveLimits({
    accounts: () => [{ id: ".claude", dir: acc, email: "a@b.c" }],
    usageDir: () => usage,
    post: (m) => posts.push(m),
    fetch: fetchFake,
    now: () => clock,
  });
  expect(await live.poll()).toBe(1);
  const file = JSON.parse(readFileSync(join(usage, ".claude", "_live.json"), "utf8"));
  expect(file).toMatchObject({ sessionId: "_live", updatedAt: clock, email: "a@b.c", rate_limits: { five_hour: { used_percentage: 55 }, seven_day: { used_percentage: 12 } } });
  expect(posts).toEqual([
    {
      type: "limitSample",
      account: ".claude",
      ts: clock,
      samples: [
        { window: "5h", percent: 55, resetsAt: 1893456000 },
        { window: "7d", percent: 12, resetsAt: null },
      ],
      email: "a@b.c",
    },
  ]);

  status = 429;
  await live.poll();
  expect(calls).toBe(2);
  clock += LIVE_LIMITS_BACKOFF_MS - 1;
  await live.poll();
  expect(calls).toBe(2);
  clock += 1;
  status = 200;
  expect(await live.poll()).toBe(1);
  expect(calls).toBe(3);
});

test("start polls at once and then on the interval, never under 60 s; stop clears it", async () => {
  const { acc, usage } = setup();
  const intervals: number[] = [];
  let tick: (() => void) | undefined;
  const timers: Timers = {
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: (fn, ms) => {
      intervals.push(ms);
      tick = fn;
      return 1;
    },
    clearInterval: () => (tick = undefined),
  };
  let calls = 0;
  const fetchFake = (async () => (calls++, new Response(body()))) as unknown as typeof fetch;
  const make = (intervalMs?: number) =>
    createLiveLimits({ accounts: () => [{ id: ".claude", dir: acc }], usageDir: () => usage, post: () => {}, fetch: fetchFake, timers, intervalMs });
  const a = make();
  a.start();
  await Bun.sleep(50);
  expect(calls).toBe(1);
  expect(intervals).toEqual([LIVE_LIMITS_MS]);
  tick?.();
  await Bun.sleep(50);
  expect(calls).toBe(2);
  a.stop();
  expect(tick).toBeUndefined();
  make(5000).start();
  expect(intervals[1]).toBe(60_000);
});
