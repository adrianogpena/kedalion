import { describe, expect, test } from "bun:test";
import type { Db } from "@kedalion/core/ports";
import { createFakeShellHost } from "@kedalion/platform/shell-host-fake";
import { openDb } from "@kedalion/platform/sqlite";
import type { App } from "../server/types";
import { CRASH_TEXT, createWindows } from "../server/windows";

interface SetupOptions {
  quit?: boolean;
  dirty?: { unsaved: number; untitled: number } | "silent";
  answer?: { ok: boolean; choice?: "alt" };
  save?: { ok: boolean } | "silent";
  noNative?: boolean;
}

function setup(options: SetupOptions = {}) {
  const db: Db = openDb(":memory:");
  db.exec(`create table window_state (id text primary key, kind text not null, view text, x integer, y integer, w integer, h integer,
    maximized integer not null default 0, open integer not null default 0)`);
  const shell = createFakeShellHost(options.noNative ? { supportsNativeWindow: false } : {});
  const published: Array<{ topic: string; data: unknown }> = [];
  const quits: string[] = [];
  const toasts: Array<{ view: string; body: string }> = [];
  const exits: number[] = [];
  const asked: Array<{ title: string }> = [];
  const events: string[] = [];
  const openWindow = shell.openWindow.bind(shell);
  shell.openWindow = (opts) => {
    events.push(`open ${opts.id}`);
    return openWindow(opts);
  };
  let clock = 0;
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
  const advance = (ms: number) => {
    const end = clock + ms;
    for (;;) {
      const next = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      next.live = false;
      clock = next.at;
      next.fn();
    }
    clock = end;
  };
  const config: Record<string, unknown> = { appearance: { zoom: 1.25 } };
  const configListeners: Array<(d: unknown) => void> = [];
  const app = {
    opts: { now: () => clock },
    log: () => ({ error() {}, warn() {}, info() {}, debug() {} }),
    config: { get: () => config },
    db: () => db,
    bus: {
      publish: (topic: string, data: unknown) => void published.push({ topic, data }),
      on: (_n: string, cb: (d: unknown) => void) => {
        configListeners.push(cb);
        return () => {};
      },
    },
    notifier: { notify: (view: string, t: { body: string }) => void toasts.push({ view, body: t.body }) },
    confirm: {
      ask: async (q: { title: string }) => {
        asked.push(q);
        events.push("confirm");
        return options.answer ?? { ok: true };
      },
    },
    exit: (c: number) => void exits.push(c),
    host: {
      pages: () => [{ page: "p-explorer", popout: "explorer" }],
      askPages: async (topic: string, data: { discard?: boolean }, _ms: number, page?: string) => {
        events.push(`${topic}${data.discard ? " discard" : ""}${page ? ` @${page}` : ""}`);
        const m = new Map<string, unknown>();
        if (topic === "ui.dirty" && options.dirty !== "silent") m.set("p-explorer", options.dirty ?? { unsaved: 0, untitled: 0 });
        if (topic === "ui.save" && options.save !== "silent") m.set("p-explorer", options.save ?? { ok: true });
        return m;
      },
      ...(options.quit ? { quit: async (r: string) => (quits.push(r), true) } : {}),
    },
  } as unknown as App;
  const windows = createWindows(
    { app, server: { launchUrl: (v) => `http://x/?c=1${v ? `#/popout/${v}` : ""}` }, shell },
    { timers: { setTimer: (fn, ms) => { const t = { at: clock + ms, fn, live: true }; timers.push(t); return () => void (t.live = false); } } },
  );
  return { db, shell, app, windows, published, quits, toasts, exits, asked, events, advance, configListeners, config };
}

const P = { x: 10, y: 20, w: 800, h: 600, maximized: false };

describe("windows", () => {
  test("main window opens guarded with zoom and saved placement; close request quits", () => {
    const t = setup({ quit: true });
    t.db.run("insert into window_state (id, kind, x, y, w, h, maximized) values ('main', 'main', 5, 6, 700, 500, 1)");
    t.windows.openMain();
    const w = t.shell.windows[0]!;
    expect(w.opts.guardClose).toBe(true);
    expect(w.opts.placement).toEqual({ x: 5, y: 6, w: 700, h: 500, maximized: true });
    expect(w.opts.title).toBe("Kedalion");
    w.requestClose();
    expect(t.quits).toEqual(["user"]);
    expect(w.closed).toBe(false);
  });

  test("openLink publishes navigate for the main window and for a popped-out view", async () => {
    const t = setup();
    t.windows.openMain();
    await t.app.host.openLink?.({ verb: "view", id: "agents" });
    await t.windows.popOut("explorer");
    await t.app.host.openLink?.({ verb: "explorer", path: "/a" });
    const nav = t.published.filter((p) => p.topic === "navigate").map((p) => p.data);
    expect(nav).toEqual([
      { window: "main", verb: "view", value: "agents" },
      { window: "explorer", verb: "explorer", value: "/a" },
    ]);
  });

  test("main close without quit handler just closes", () => {
    const t = setup();
    t.windows.openMain();
    const w = t.shell.windows[0]!;
    w.requestClose();
    void Promise.resolve().then(() => {});
    expect(w.closed).toBe(true);
  });

  test("placement is saved 1000 ms after a change", () => {
    const t = setup();
    t.windows.openMain();
    t.shell.windows[0]!.setPlacement(P);
    t.advance(999);
    expect(t.db.get("select * from window_state where id = 'main'")).toBeUndefined();
    t.advance(1);
    expect(t.db.get("select x, y, w, h from window_state where id = 'main'")).toEqual({ x: 10, y: 20, w: 800, h: 600 });
  });

  test("pop-out: id is the view, open=1, windows topic, focus on second call, invalid input", async () => {
    const t = setup();
    expect(await t.windows.popOut("agents")).toEqual({ id: "agents" });
    expect(t.db.get("select open, view, kind from window_state where id = 'popout-agents'")).toEqual({ open: 1, view: "agents", kind: "popout" });
    expect(t.published.at(-1)).toEqual({ topic: "windows", data: [{ id: "agents", view: "agents" }] });
    await t.windows.popOut("agents");
    expect(t.shell.windows).toHaveLength(1);
    expect(t.shell.windows[0]!.opts.title).toBe("Agents");
    expect(t.shell.windows[0]!.opts.url).toContain("#/popout/agents");
    await expect(t.windows.popOut("bad view")).rejects.toThrow("Invalid pop-out view or title");
    await expect(t.windows.popOut("ok", "x".repeat(201))).rejects.toThrow("Invalid pop-out view or title");
  });

  async function closePopOut(options: SetupOptions) {
    const t = setup(options);
    await t.windows.popOut("explorer");
    t.events.length = 0;
    const w = t.shell.windows[0]!;
    w.requestClose();
    await new Promise((r) => setTimeout(r, 0));
    return { ...t, w };
  }

  const DIRTY = { unsaved: 2, untitled: 0 };

  test("opening the Explorer pop-out flushes every page first; focusing it and other views ask nobody", async () => {
    const t = setup();
    await t.windows.popOut("explorer");
    await t.windows.popOut("explorer");
    await t.windows.popOut("agents");
    expect(t.events).toEqual(["ui.flush", "open explorer", "open agents"]);
  });

  test("dirty pop-out: Save saves, flushes, closes and returns the view", async () => {
    const t = await closePopOut({ dirty: DIRTY });
    expect(t.events).toEqual(["ui.dirty @p-explorer", "confirm", "ui.save @p-explorer", "ui.flush @p-explorer"]);
    expect(t.asked[0]).toMatchObject({ title: "Unsaved changes", ok: "Save", alt: { label: "Don't Save", danger: true } });
    expect(t.w.closed).toBe(true);
    expect(t.db.get("select open from window_state where id = 'popout-explorer'")).toEqual({ open: 0 });
    expect(t.windows.list()).toEqual([]);
    expect(t.published.at(-1)).toEqual({ topic: "windows", data: [] });
  });

  test("dirty pop-out: Don't Save discards, flushes and closes", async () => {
    const t = await closePopOut({ dirty: DIRTY, answer: { ok: true, choice: "alt" } });
    expect(t.events).toEqual(["ui.dirty @p-explorer", "confirm", "ui.flush discard @p-explorer", "ui.flush @p-explorer"]);
    expect(t.w.closed).toBe(true);
  });

  test("dirty pop-out stays open on cancel and on a failed or silent save", async () => {
    const cancelled = await closePopOut({ dirty: DIRTY, answer: { ok: false } });
    expect(cancelled.events).toEqual(["ui.dirty @p-explorer", "confirm"]);
    expect(cancelled.w.closed).toBe(false);
    for (const save of [{ ok: false }, "silent"] as const) {
      const t = await closePopOut({ dirty: DIRTY, save });
      expect(t.events).toEqual(["ui.dirty @p-explorer", "confirm", "ui.save @p-explorer"]);
      expect(t.w.closed).toBe(false);
    }
  });

  test("a clean Explorer pop-out flushes and closes without asking", async () => {
    const t = await closePopOut({});
    expect(t.events).toEqual(["ui.dirty @p-explorer", "ui.flush @p-explorer"]);
    expect(t.w.closed).toBe(true);
  });

  test("a page that does not answer counts as dirty", async () => {
    const t = await closePopOut({ dirty: "silent", answer: { ok: false } });
    expect(t.asked).toHaveLength(1);
  });

  test("restoreOpenSet reopens open pop-outs at their placement; closeAll clears the open flags", async () => {
    const t = setup();
    t.db.run("insert into window_state (id, kind, view, x, y, w, h, open) values ('popout-agents', 'popout', 'agents', 1, 2, 300, 200, 1)");
    t.db.run("insert into window_state (id, kind, view, open) values ('popout-browser', 'popout', 'browser', 0)");
    t.windows.restoreOpenSet();
    expect(t.shell.windows.map((w) => w.opts.id)).toEqual(["agents"]);
    expect(t.shell.windows[0]!.opts.placement).toEqual({ x: 1, y: 2, w: 300, h: 200, maximized: false });
    t.windows.openMain();
    t.shell.windows[0]!.setPlacement(P);
    await t.windows.closeAll();
    expect(t.shell.windows.every((w) => w.closed)).toBe(true);
    expect(t.db.get("select open, x from window_state where id = 'popout-agents'")).toEqual({ open: 0, x: 10 });
    expect(t.windows.list()).toEqual([]);
  });

  test("crash reopens a pop-out 3 times in 60 s, then gives up with a toast", async () => {
    const t = setup();
    await t.windows.popOut("agents");
    for (let i = 0; i < 3; i++) {
      t.shell.windows.at(-1)!.crash();
      expect(t.shell.windows.at(-1)!.closed).toBe(false);
    }
    expect(t.shell.windows).toHaveLength(4);
    t.shell.windows.at(-1)!.crash();
    expect(t.shell.windows.at(-1)!.closed).toBe(true);
    expect(t.shell.windows).toHaveLength(4);
    expect(t.toasts).toEqual([{ view: "app", body: CRASH_TEXT }]);
    expect(t.db.get("select open from window_state where id = 'popout-agents'")).toEqual({ open: 0 });
  });

  test("crashes spread over more than 60 s keep reopening", async () => {
    const t = setup();
    await t.windows.popOut("agents");
    for (let i = 0; i < 6; i++) {
      t.advance(30_000);
      t.shell.windows.at(-1)!.crash();
    }
    expect(t.shell.windows).toHaveLength(7);
    expect(t.toasts).toEqual([]);
  });

  test("main crash loop shows the error box and exits as a crash", () => {
    const t = setup();
    t.windows.openMain();
    for (let i = 0; i < 4; i++) t.shell.windows.at(-1)!.crash();
    expect(t.shell.errors).toEqual([{ title: "Kedalion", message: CRASH_TEXT }]);
    expect(t.exits).toEqual([1]);
  });

  test("no native window support refuses pop-outs and restores nothing", async () => {
    const t = setup({ noNative: true });
    t.db.run("insert into window_state (id, kind, view, open) values ('popout-agents', 'popout', 'agents', 1)");
    t.windows.restoreOpenSet();
    expect(t.shell.windows).toEqual([]);
    await expect(t.windows.popOut("agents")).rejects.toThrow();
  });
});
