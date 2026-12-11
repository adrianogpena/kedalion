import { describe, expect, test } from "bun:test";
import type { Db } from "@kedalion/core/ports";
import { openDb } from "@kedalion/platform/sqlite";
import { createTicks, localDay, REFETCH_DELAY_MS, STABLE_MS, TICK_MS } from "../server/restore";
import type { App } from "../server/types";

const DAY = 86_400_000;
const T0 = new Date(2026, 11, 11, 10, 0, 0).getTime();

function setup(start = T0) {
  let now = start;
  const intervals: Array<() => void> = [];
  const timeouts: Array<{ at: number; fn: () => void; live: boolean }> = [];
  const clock = {
    now: () => now,
    setInterval(fn: () => void) {
      intervals.push(fn);
      return () => void intervals.splice(intervals.indexOf(fn), 1);
    },
    setTimeout(fn: () => void, ms: number) {
      const t = { at: now + ms, fn, live: true };
      timeouts.push(t);
      return () => {
        t.live = false;
      };
    },
  };
  const db: Db = openDb(":memory:");
  db.exec("create table app_state (key text primary key, value text)");
  db.exec("create table tool_call (id text primary key, at integer not null)");
  db.exec("create table collector_cache (key text primary key, value text, fetched_at integer)");
  db.run("insert into app_state values ('unclean_count', '2')");
  const app = {
    home: "h",
    log: () => ({ error() {}, warn() {}, info() {}, debug() {} }),
    db: () => db,
  } as unknown as App;
  const calls: string[] = [];
  const fail = { backup: false };
  const extras = {
    reconcile: () => void calls.push("reconcile"),
    refetch: () => void calls.push("refetch"),
    backup: () => {
      calls.push("backup");
      if (fail.backup) throw new Error("disk full");
    },
  };
  const ticks = createTicks(app, clock, extras);
  const advance = (ms: number) => {
    now += ms;
    for (const t of timeouts) if (t.live && t.at <= now) {
      t.live = false;
      t.fn();
    }
  };
  const tick = async (ms = TICK_MS) => {
    advance(ms);
    for (const fn of [...intervals]) fn();
    await Promise.resolve();
    await Promise.resolve();
  };
  const state = (k: string) => db.get<{ value: string }>("select value from app_state where key = ?", [k])?.value;
  return { db, ticks, calls, tick, advance, state, fail, intervals, timeouts };
}

describe("daily maintenance", () => {
  test("runs at start, purges old rows, sets the day, once per day", async () => {
    const s = setup();
    s.db.run("insert into tool_call values ('old', ?), ('new', ?)", [T0 - 91 * DAY, T0 - DAY]);
    s.db.run("insert into collector_cache values ('old', 'x', ?), ('new', 'x', ?), ('none', 'x', null)", [T0 - 31 * DAY, T0 - DAY]);
    s.ticks.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(s.calls).toEqual(["backup"]);
    expect(s.state("maintenance.day")).toBe(localDay(T0));
    expect(s.db.all("select id from tool_call").map((r) => (r as { id: string }).id)).toEqual(["new"]);
    expect(s.db.all("select key from collector_cache order by key").map((r) => (r as { key: string }).key)).toEqual(["new", "none"]);
    await s.tick();
    await s.tick();
    expect(s.calls).toEqual(["backup"]);
    s.ticks.stop();
  });

  test("a stored day equal to today skips everything", async () => {
    const s = setup();
    s.db.run("insert into app_state values ('maintenance.day', ?)", [localDay(T0)]);
    s.ticks.start();
    await Promise.resolve();
    expect(s.calls).toEqual([]);
    s.ticks.stop();
  });

  test("a new local date on a tick runs it again", async () => {
    const s = setup();
    s.ticks.start();
    await Promise.resolve();
    await s.tick();
    for (let i = 0; i < 14; i++) await s.tick(60 * 60_000);
    expect(s.calls.filter((c) => c === "backup").length).toBe(2);
    expect(s.state("maintenance.day")).not.toBe(localDay(T0));
    s.ticks.stop();
  });

  test("a failed backup leaves the day unset and is not retried until the next day or start", async () => {
    const s = setup();
    s.fail.backup = true;
    s.ticks.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(s.state("maintenance.day")).toBeUndefined();
    await s.tick();
    expect(s.calls).toEqual(["backup"]);
    s.ticks.stop();
  });
});

describe("resume", () => {
  test("an on-time tick is not a resume", async () => {
    const s = setup();
    s.ticks.start();
    await s.tick();
    s.advance(REFETCH_DELAY_MS);
    expect(s.calls).not.toContain("reconcile");
    expect(s.calls).not.toContain("refetch");
    s.ticks.stop();
  });

  test("a tick more than 2 min late reconciles now and refetches 15 s later", async () => {
    const s = setup();
    s.ticks.start();
    await s.tick(TICK_MS + 121_000);
    expect(s.calls).toContain("reconcile");
    expect(s.calls).not.toContain("refetch");
    s.advance(REFETCH_DELAY_MS - 1);
    expect(s.calls).not.toContain("refetch");
    s.advance(1);
    expect(s.calls).toContain("refetch");
    s.ticks.stop();
  });

});

describe("stable run", () => {
  test("unclean_count is 0 after 10 minutes, not before", () => {
    const s = setup();
    s.ticks.start();
    s.advance(STABLE_MS - 1);
    expect(s.state("unclean_count")).toBe("2");
    s.advance(1);
    expect(s.state("unclean_count")).toBe("0");
    s.ticks.stop();
  });

  test("stop cancels the timers", () => {
    const s = setup();
    s.ticks.start();
    s.ticks.stop();
    s.advance(STABLE_MS);
    expect(s.state("unclean_count")).toBe("2");
    expect(s.intervals).toHaveLength(0);
  });
});
