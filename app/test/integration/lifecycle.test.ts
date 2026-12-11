import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { CRASH_LOOP_QUESTION } from "@kedalion/core";
import { crashStop, decisionOf, guard, readState, start, stepsOf, tempHome, type Started } from "./harness";

setDefaultTimeout(60_000);

let home: { home: string; remove(): void };
const live: Started[] = [];

beforeEach(() => {
  home = tempHome();
  guard.text = undefined;
});
afterEach(async () => {
  for (const s of live.splice(0)) {
    try {
      await crashStop(s);
    } catch {}
  }
  home.remove();
});

async function boot(options: Parameters<typeof start>[1] = {}): Promise<Started> {
  const s = await start(home.home, options);
  live.push(s);
  return s;
}

const closeOk = async (s: Started) => {
  live.splice(live.indexOf(s), 1);
  expect(await s.app.host.quit?.("user")).toBe(true);
  expect(s.exits).toEqual([0]);
};

describe("start and quit over a temp home", () => {
  test("a first start is clean, opens the main window and reaches every step", async () => {
    const s = await boot();
    expect(decisionOf(s)).toBe("clean");
    expect(stepsOf(s)).toEqual([
      "lock", "listen", "swap", "db", "migrate", "crash", "importer", "approvals", "modules",
      "worker", "mcp", "statusline", "files", "collectors", "agents", "window",
    ]);
    expect(s.shell.windows.map((w) => w.opts.id)).toEqual(["main"]);
    expect(s.app.state.ready).toBe(true);
  });

  test("a blocked quit changes nothing; the next quit goes through", async () => {
    const s = await boot({ answer: () => ({ ok: false }) });
    guard.text = "A build is running.";
    expect(await s.app.host.quit?.("user")).toBe(false);
    expect(s.exits).toEqual([]);
    expect(s.asked.map((q) => q.title)).toEqual(["Quit Kedalion?"]);
    expect(s.asked[0]?.message).toContain("A build is running.");
    expect(s.shell.windows[0]?.closed).toBe(false);
    expect(s.app.db().get<{ value: string }>("select value from app_state where key = 'shutdown.clean'")?.value).toBe("false");
    guard.text = undefined;
    await closeOk(s);
    expect(s.shell.windows[0]?.closed).toBe(true);
  });

  test("an idle app quits without a question", async () => {
    const s = await boot();
    await closeOk(s);
    expect(s.asked).toEqual([]);
  });

  test("a clean quit, then a start: decision clean, flags reset", async () => {
    const s = await boot();
    await closeOk(s);
    expect(readState(home.home)).toMatchObject({ "shutdown.clean": "true", "shutdown.reason": "user", unclean_count: "0" });
    const next = await boot();
    expect(decisionOf(next)).toBe("clean");
    expect(stepsOf(next)).not.toContain("restore");
    expect(next.asked).toEqual([]);
  });

  test("an unclean stop, then a start: restore", async () => {
    const s = await boot();
    live.splice(live.indexOf(s), 1);
    await crashStop(s);
    const next = await boot();
    expect(decisionOf(next)).toBe("restore");
    expect(stepsOf(next).slice(-2)).toEqual(["window", "restore"]);
    expect(next.asked).toEqual([]);
    expect(next.result.boot.status === "started" && next.result.boot.uncleanCount).toBe(1);
  });

  test("an OS logoff, then a start: restore without counting", async () => {
    const s = await boot();
    live.splice(live.indexOf(s), 1);
    await s.shell.endSession.query();
    await s.shell.endSession.end(true);
    expect(s.exits).toEqual([0]);
    expect(readState(home.home)).toMatchObject({ "shutdown.clean": "false", "shutdown.reason": "os" });
    const next = await boot();
    expect(decisionOf(next)).toBe("restore");
    expect(next.result.boot.status === "started" && next.result.boot.uncleanCount).toBe(0);
  });

  test("an OS logoff that is cancelled leaves no reason behind", async () => {
    const s = await boot();
    await s.shell.endSession.query();
    expect(readState(home.home)["shutdown.reason"]).toBe("os");
    await s.shell.endSession.end(false);
    expect(s.app.db().get<{ value: string }>("select value from app_state where key = 'shutdown.reason'")?.value).toBe("");
    expect(s.exits).toEqual([]);
  });

  test("two unclean stops in a row: ask, and Start clean resets the count", async () => {
    const first = await boot();
    live.splice(live.indexOf(first), 1);
    await crashStop(first);
    const second = await boot();
    expect(decisionOf(second)).toBe("restore");
    live.splice(live.indexOf(second), 1);
    await crashStop(second);

    const third = await boot({ answer: (q) => (q.message === CRASH_LOOP_QUESTION ? { ok: true, choice: "alt" } : { ok: true }) });
    expect(decisionOf(third)).toBe("ask");
    expect(stepsOf(third).slice(-2)).toEqual(["window", "crashDialog"]);
    expect(third.asked.map((q) => q.title)).toEqual(["Kedalion did not close properly"]);
    expect(third.app.db().get<{ value: string }>("select value from app_state where key = 'unclean_count'")?.value).toBe("0");
  });
});
