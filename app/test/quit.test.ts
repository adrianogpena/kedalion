import { describe, expect, test } from "bun:test";
import type { ConfirmQuestion, ConfirmResult } from "@kedalion/core";
import type { Db } from "@kedalion/core/ports";
import { createFakeShellHost } from "@kedalion/platform/shell-host-fake";
import { openDb } from "@kedalion/platform/sqlite";
import { createQuit, NOT_RESPONDING } from "../server/quit";
import type { App } from "../server/types";

interface Options {
  pages?: string[];
  dirty?: Record<string, unknown>;
  save?: Record<string, unknown>;
  guards?: Array<() => string | undefined>;
  answer?: (q: ConfirmQuestion) => ConfirmResult | Promise<ConfirmResult>;
  config?: Record<string, unknown>;
  flushWorker?: () => Promise<void>;
  failStep?: "quitModules" | "closeAll";
}

function setup(o: Options = {}) {
  const db: Db = openDb(":memory:");
  db.exec("create table app_state (key text primary key, value text)");
  db.exec("create table runtime_state (key text primary key, value text, updated_at integer)");
  db.run("insert into runtime_state values ('explorer.journal.abc', '{}', 1), ('browser.tabs', '{}', 1), ('collector.baseline.k', '{}', 1)");
  db.run("insert into app_state values ('shutdown.clean', 'false'), ('shutdown.reason', ''), ('unclean_count', '1')");
  const events: string[] = [];
  const asked: ConfirmQuestion[] = [];
  const askedOpts: unknown[] = [];
  const exits: number[] = [];
  const topics: string[] = [];
  const pages = o.pages ?? ["p1"];
  const app = {
    opts: { now: () => 0 },
    log: () => ({ error() {}, warn() {}, info() {}, debug() {} }),
    config: { get: () => o.config ?? {} },
    registry: { modules: [] },
    db: () => db,
    confirm: {
      ask: async (q: ConfirmQuestion, opts: unknown) => {
        asked.push(q);
        askedOpts.push(opts);
        return o.answer ? o.answer(q) : { ok: true };
      },
    },
    quitModules: async () => {
      events.push("modules");
      if (o.failStep === "quitModules") throw new Error("boom");
    },
    exit: (c: number) => void exits.push(c),
    host: {
      pages: () => pages.map((page) => ({ page })),
      askPages: async (topic: string) => {
        topics.push(topic);
        const src = topic === "ui.dirty" ? (o.dirty ?? {}) : topic === "ui.save" ? (o.save ?? Object.fromEntries(pages.map((p) => [p, { ok: true }]))) : {};
        return new Map(Object.entries(src));
      },
    },
  } as unknown as App;
  const shell = createFakeShellHost();
  const windows = {
    openMain() {},
    popOut: async () => ({ id: "x" }),
    popIn: async () => {},
    list: () => [],
    restoreOpenSet() {},
    async closeAll() {
      events.push("windows");
      if (o.failStep === "closeAll") throw new Error("boom");
    },
    focusMain() {
      events.push("focus");
    },
  };
  const origExit = app.exit;
  app.exit = (c: number) => {
    events.push("exit");
    origExit(c);
  };
  const quit = createQuit(
    { app, windows, shell, ...(o.flushWorker ? { flushWorker: o.flushWorker } : {}) },
    { guards: () => o.guards ?? [] },
  );
  const state = () => Object.fromEntries(db.all<{ key: string; value: string }>("select key, value from app_state").map((r) => [r.key, r.value]));
  const runtime = () => db.all<{ key: string }>("select key from runtime_state order by key").map((r) => r.key);
  return { app, db, shell, quit, events, asked, askedOpts, exits, topics, state, runtime };
}

const clean = { p1: { unsaved: 0, untitled: 0 } };

describe("quit guard", () => {
  test("nothing blocks: no dialog, shutdown in order, flags clean", async () => {
    const t = setup({ dirty: clean });
    expect(await t.quit.quit("user")).toBe(true);
    expect(t.asked).toEqual([]);
    expect(t.events).toEqual(["modules", "windows", "exit"]);
    expect(t.exits).toEqual([0]);
    expect(t.state()).toEqual({ "shutdown.clean": "true", "shutdown.reason": "user", unclean_count: "0" });
    expect(t.runtime()).toEqual(["explorer.journal.abc"]);
    expect(t.app.host.quit).toBeDefined();
  });

  test("every item is listed with the exact dialog and the quit flag", async () => {
    const t = setup({ dirty: { p1: { unsaved: 2, untitled: 1 } }, guards: [() => "1 Claude session is working and will be stopped.", () => undefined, () => "An uncommitted SQL transaction will be rolled back."], pages: ["p1", "p2"] });
    expect(await t.quit.quit("user")).toBe(true);
    expect(t.asked).toEqual([
      {
        title: "Quit Kedalion?",
        message: ["2 unsaved files", "1 Claude session is working and will be stopped.", "An uncommitted SQL transaction will be rolled back.", NOT_RESPONDING].join("\n"),
        ok: "Save all and quit",
        alt: { label: "Quit without saving", danger: true },
      },
    ]);
    expect(t.askedOpts).toEqual([{ quit: true }]);
  });

  test("without unsaved tabs the buttons are Quit (danger) and Cancel", async () => {
    const t = setup({ dirty: clean, guards: [() => "busy"] });
    await t.quit.quit("user");
    expect(t.asked).toEqual([{ title: "Quit Kedalion?", message: "busy", ok: "Quit", danger: true }]);
  });

  test("an unresponsive page counts as dirty", async () => {
    const t = setup({ dirty: {} });
    await t.quit.quit("user");
    expect(t.asked[0]?.message).toBe(NOT_RESPONDING);
  });

  test("cancel keeps windows and flags", async () => {
    const t = setup({ dirty: clean, guards: [() => "busy"], answer: () => ({ ok: false }) });
    expect(await t.quit.quit("user")).toBe(false);
    expect(t.events).toEqual([]);
    expect(t.exits).toEqual([]);
    expect(t.state()["shutdown.clean"]).toBe("false");
    expect(await t.quit.quit("user")).toBe(false);
  });

  test("noWindow cancels", async () => {
    const t = setup({ dirty: clean, guards: [() => "busy"], answer: () => ({ ok: false, reason: "noWindow" }) });
    expect(await t.quit.quit("user")).toBe(false);
    expect(t.exits).toEqual([]);
  });

  test("Save all and quit saves first; a failed save cancels", async () => {
    const ok = setup({ dirty: { p1: { unsaved: 1, untitled: 0 } } });
    expect(await ok.quit.quit("user")).toBe(true);
    expect(ok.topics).toEqual(["ui.dirty", "ui.save"]);

    const bad = setup({ dirty: { p1: { unsaved: 1, untitled: 0 } }, save: { p1: { ok: false } } });
    expect(await bad.quit.quit("user")).toBe(false);
    expect(bad.events).toEqual([]);
    expect(bad.exits).toEqual([]);
  });

  test("Quit without saving does not save", async () => {
    const t = setup({ dirty: { p1: { unsaved: 1, untitled: 0 } }, answer: () => ({ ok: true, choice: "alt" }) });
    expect(await t.quit.quit("user")).toBe(true);
    expect(t.topics).toEqual(["ui.dirty"]);
  });

  test("confirmCloseDirty false saves without listing the files", async () => {
    const t = setup({ dirty: { p1: { unsaved: 3, untitled: 0 } }, config: { explorer: { confirmCloseDirty: false } } });
    expect(await t.quit.quit("user")).toBe(true);
    expect(t.asked).toEqual([]);
    expect(t.topics).toEqual(["ui.dirty", "ui.save"]);
  });

  test("a signal skips the dialog and the questions", async () => {
    const t = setup({ guards: [() => "busy"] });
    expect(await t.quit.quit("signal")).toBe(true);
    expect(t.asked).toEqual([]);
    expect(t.topics).toEqual([]);
    expect(t.exits).toEqual([0]);
  });

  test("a second call while the dialog is open only focuses", async () => {
    let release: (r: ConfirmResult) => void = () => {};
    const t = setup({ dirty: clean, guards: [() => "busy"], answer: () => new Promise<ConfirmResult>((res) => (release = res)) });
    const first = t.quit.quit("user");
    await Bun.sleep(5);
    expect(await t.quit.quit("user")).toBe(false);
    expect(t.events).toEqual(["focus"]);
    release({ ok: false });
    expect(await first).toBe(false);
  });
});

describe("shutdown", () => {
  test("a throwing step is logged and the next still runs", async () => {
    const t = setup({ dirty: clean, failStep: "quitModules" });
    expect(await t.quit.quit("user")).toBe(true);
    expect(t.events).toEqual(["modules", "windows", "exit"]);
    expect(t.state()["shutdown.clean"]).toBe("true");
    const w = setup({ dirty: clean, failStep: "closeAll" });
    await w.quit.quit("user");
    expect(w.exits).toEqual([0]);
  });

  test("the worker flush runs before runtime_state is cleared and a hung flush is cut at 5 s", async () => {
    const calls: string[] = [];
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const t = setup({ dirty: clean, flushWorker: async () => void calls.push("flush") });
    await t.quit.quit("user");
    expect(calls).toEqual(["flush"]);

    const db: Db = openDb(":memory:");
    db.exec("create table app_state (key text primary key, value text)");
    db.exec("create table runtime_state (key text primary key, value text, updated_at integer)");
    const exits: number[] = [];
    const app = {
      opts: {},
      log: () => ({ error() {}, warn() {}, info() {}, debug() {} }),
      config: { get: () => ({}) },
      registry: { modules: [] },
      db: () => db,
      confirm: { ask: async () => ({ ok: true }) },
      quitModules: async () => {},
      exit: (c: number) => void exits.push(c),
      host: { pages: () => [], askPages: async () => new Map() },
    } as unknown as App;
    const q = createQuit(
      { app, windows: { closeAll: async () => {}, focusMain() {} } as never, shell: createFakeShellHost(), flushWorker: () => new Promise(() => {}) },
      { setTimer: (fn, ms) => (timers.push({ fn, ms }), () => {}) },
    );
    const done = q.quit("user");
    await Bun.sleep(5);
    expect(exits).toEqual([]);
    expect(timers.map((x) => x.ms)).toEqual([5000]);
    timers[0]!.fn();
    expect(await done).toBe(true);
    expect(exits).toEqual([0]);
  });
});

describe("end of session", () => {
  test("query writes reason os first, flushes within the budget and allows; end confirmed exits unclean", async () => {
    const t = setup({ dirty: clean, flushWorker: async () => {} });
    await t.shell.endSession.query();
    expect(t.state()["shutdown.reason"]).toBe("os");
    expect(t.topics).toEqual(["ui.flush"]);
    expect(t.state()["shutdown.clean"]).toBe("false");
    await t.shell.endSession.end(true);
    expect(t.events).toEqual(["modules", "exit"]);
    expect(t.state()["shutdown.clean"]).toBe("false");
    expect(t.state()["shutdown.reason"]).toBe("os");
    expect(t.exits).toEqual([0]);
  });

  test("a veto clears the reason and the app keeps running", async () => {
    const t = setup({ dirty: clean });
    await t.shell.endSession.query();
    await t.shell.endSession.end(false);
    expect(t.state()["shutdown.reason"]).toBe("");
    expect(t.state()["shutdown.clean"]).toBe("false");
    expect(t.exits).toEqual([]);
    expect(t.events).toEqual([]);
  });

  test("a hung flush is cut at the 4 s budget", async () => {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const db: Db = openDb(":memory:");
    db.exec("create table app_state (key text primary key, value text)");
    const shell = createFakeShellHost();
    const app = {
      opts: {},
      log: () => ({ error() {}, warn() {}, info() {}, debug() {} }),
      config: { get: () => ({}) },
      registry: { modules: [] },
      db: () => db,
      confirm: { ask: async () => ({ ok: true }) },
      quitModules: async () => {},
      exit() {},
      host: { pages: () => [], askPages: async () => new Map() },
    } as unknown as App;
    createQuit(
      { app, windows: { closeAll: async () => {}, focusMain() {} } as never, shell, flushWorker: () => new Promise(() => {}) },
      { setTimer: (fn, ms) => (timers.push({ fn, ms }), () => {}) },
    );
    let finished = false;
    const q = shell.endSession.query().then(() => (finished = true));
    await Bun.sleep(5);
    expect(finished).toBe(false);
    expect(timers.map((x) => x.ms)).toEqual([4000]);
    timers[0]!.fn();
    await q;
    expect(finished).toBe(true);
  });
});
