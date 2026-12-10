import { describe, expect, test } from "bun:test";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations } from "../../src/ext/g5";
import { createFxSync, createGitPoll, createTransitions, fxTopic, gitStanding, statusToast, storeRate, touchedFiles, diskDrift, sessionLink } from "../../src/ext/g16";
import type { Timers } from "../../src/runtime/timers";

function fakeTimers() {
  let t = 0;
  const pending: { id: number; at: number; fn: () => void }[] = [];
  let seq = 0;
  const timers: Timers = {
    setTimeout(fn, ms) {
      const id = ++seq;
      pending.push({ id, at: t + ms, fn });
      return id;
    },
    clearTimeout(h) {
      const i = pending.findIndex((p) => p.id === h);
      if (i >= 0) pending.splice(i, 1);
    },
    setInterval: () => 0,
    clearInterval: () => {},
  };
  const advance = async (ms: number) => {
    const end = t + ms;
    for (;;) {
      pending.sort((a, b) => a.at - b.at);
      const next = pending[0];
      if (!next || next.at > end) break;
      pending.shift();
      t = next.at;
      next.fn();
      await Promise.resolve();
      await Promise.resolve();
    }
    t = end;
  };
  return { timers, advance, pending };
}

describe("transitions", () => {
  test("first observation and return to the list are baselines", () => {
    const tr = createTransitions();
    expect(tr.diff([{ id: "a", status: "running" }])).toEqual([]);
    expect(tr.diff([{ id: "a", status: "done" }])).toEqual([{ id: "a", from: "running", to: "done" }]);
    expect(tr.diff([])).toEqual([]);
    expect(tr.diff([{ id: "a", status: "running" }])).toEqual([]);
    expect(tr.diff([{ id: "a", status: "running" }])).toEqual([]);
  });

  test("toasts only for needs-you, done, error and exited; link format", () => {
    expect(statusToast("needs-you")).toEqual({ prefix: "Needs you", switch: "notifyNeedsYou" });
    expect(statusToast("done")?.prefix).toBe("Done");
    expect(statusToast("exited")).toEqual({ prefix: "Error", switch: "notifyError" });
    expect(statusToast("running")).toBeUndefined();
    expect(statusToast("stopped")).toBeUndefined();
    expect(sessionLink("abc")).toBe("kedalion://session?id=abc");
  });
});

describe("git poll", () => {
  test("polls at once, then 5 s after the previous call, only while shown", async () => {
    const { timers, advance } = fakeTimers();
    const calls: string[] = [];
    const published: unknown[] = [];
    let enabled = true;
    const poll = createGitPoll({
      status: async ({ cwd }) => {
        calls.push(cwd);
        return { branch: "main", ahead: 1, behind: 0, dirty: 2 };
      },
      publish: (p) => published.push(p),
      enabled: () => enabled,
      timers,
    });
    await advance(10_000);
    expect(calls).toEqual([]);
    poll.setShown("C:/w");
    await advance(0);
    expect(calls).toEqual(["C:/w"]);
    expect(published[0]).toEqual({ "C:/w": { branch: "main", ahead: 1, behind: 0, dirty: 2 } });
    await advance(4999);
    expect(calls.length).toBe(1);
    await advance(1);
    expect(calls.length).toBe(2);
    poll.setShown("C:/other");
    await advance(0);
    expect(calls.at(-1)).toBe("C:/other");
    poll.setShown(null);
    await advance(20_000);
    expect(calls.length).toBe(3);
    enabled = false;
    poll.setShown("C:/w");
    await advance(20_000);
    expect(calls.length).toBe(3);
  });

  test("a failing git call publishes null", async () => {
    const { timers, advance } = fakeTimers();
    const published: unknown[] = [];
    const poll = createGitPoll({
      status: async () => {
        throw new Error("no git");
      },
      publish: (p) => published.push(p),
      enabled: () => true,
      timers,
    });
    poll.setShown("C:/w");
    await advance(0);
    expect(published).toEqual([{ "C:/w": null }]);
    poll.stop();
  });
});

describe("fx", () => {
  function setup() {
    const db = openDb(":memory:");
    for (const m of agentsMigrations) m.up(db);
    return db;
  }

  test("subscribes per non-USD currency, resubscribes on change, retries a failing subscribe", () => {
    const db = setup();
    const subs = new Map<string, (d: unknown) => void>();
    const offs: string[] = [];
    let currencies = ["USD", "EUR"];
    let failing = true;
    const fx = createFxSync({
      db,
      subscribe(topic, listener) {
        if (failing) throw new Error("not ready");
        subs.set(topic, listener);
        return () => {
          offs.push(topic);
          subs.delete(topic);
        };
      },
      currencies: () => currencies,
      now: () => Date.UTC(2026, 11, 10, 12),
    });
    fx.sync();
    expect(fx.active()).toEqual([]);
    failing = false;
    fx.sync();
    expect(fx.active()).toEqual(["EUR"]);
    expect([...subs.keys()]).toEqual([fxTopic("EUR")]);
    expect(fxTopic("EUR")).toBe('fx:{"base":"USD","quote":"EUR","days":30}');
    currencies = ["brl", "USD"];
    fx.sync();
    expect(fx.active()).toEqual(["BRL"]);
    expect(offs).toEqual([fxTopic("EUR")]);
  });

  test("a pushed series stores the last rate as BASE/QUOTE; a day keeps one rate", () => {
    const db = setup();
    let at = Date.UTC(2026, 11, 10, 9);
    const listeners: ((d: unknown) => void)[] = [];
    const fx = createFxSync({ db, subscribe: (_t, l) => (listeners.push(l), () => {}), currencies: () => ["EUR"], now: () => at });
    fx.sync();
    listeners[0]!({ base: "USD", quote: "EUR", dates: ["a", "b"], values: [0.9, 0.92], live: true });
    expect(db.all("SELECT pair, value, live FROM fx_updates")).toEqual([{ pair: "USD/EUR", value: 0.92, live: 1 }]);
    listeners[0]!({ base: "USD", quote: "EUR", dates: ["a", "b"], values: [0.9, 0.92] });
    expect(db.all("SELECT * FROM fx_updates").length).toBe(1);
    at += 3600_000;
    listeners[0]!({ base: "USD", quote: "EUR", dates: ["a"], values: [0.95] });
    expect(db.all("SELECT value FROM fx_updates")).toEqual([{ value: 0.95 }]);
    at += 24 * 3600_000;
    expect(storeRate(db, "USD/EUR", at, 0.96, false)).toBe(true);
    expect(db.all("SELECT value FROM fx_updates ORDER BY at")).toEqual([{ value: 0.95 }, { value: 0.96 }]);
    expect(storeRate(db, "USD/EUR", at + 1, Number.NaN, false)).toBe(false);
  });
});

describe("file status", () => {
  const steps = [
    { kind: "tool", file: "/w/a.ts", edits: [{}], ts: 1000 },
    { kind: "tool", file: "/w/read.ts", ts: 1000 },
    { kind: "tool", shellFiles: [{ path: "/w/gone.ts", op: "delete" }], ts: 2000 },
    { kind: "user" },
  ];

  test("touched files and disk drift", () => {
    const touched = touchedFiles(steps);
    expect([...touched.keys()]).toEqual(["/w/a.ts", "/w/read.ts", "/w/gone.ts"]);
    const drift = diskDrift(touched, (p) => (p === "/w/a.ts" ? { mtimeMs: 9000 } : p === "/w/gone.ts" ? { mtimeMs: 1 } : undefined));
    expect(drift).toEqual({ "/w/a.ts": "changed", "/w/gone.ts": "changed" });
    expect(diskDrift(touched, () => undefined)).toEqual({ "/w/a.ts": "missing" });
  });

  test("git standing relative to cwd, outside and clean", () => {
    const touched = touchedFiles([
      { kind: "tool", file: "/w/a.ts", edits: [{}] },
      { kind: "tool", file: "/w/b.ts", edits: [{}] },
      { kind: "tool", file: "/other/c.ts", edits: [{}] },
      { kind: "tool", file: "/w/d.ts", edits: [{}] },
    ]);
    const out = gitStanding(touched, "/w", [
      { path: "a.ts", index: ".", worktree: "M", group: "unstaged" },
      { path: "b.ts", index: "?", worktree: "?", group: "untracked" },
    ]);
    expect(out).toEqual({ "/w/a.ts": "modified", "/w/b.ts": "untracked", "/other/c.ts": "outside", "/w/d.ts": "clean" });
  });
});
