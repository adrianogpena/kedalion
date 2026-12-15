import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CRASH_LOOP_QUESTION, type ConfirmQuestion, type ConfirmResult, type HookContext } from "@kedalion/core";
import type { Db } from "@kedalion/core/ports";
import { baselineMode, setBaselineMode } from "@kedalion/collectors/baseline";
import { openDb } from "@kedalion/platform/sqlite";
import { encryptVault } from "@kedalion/store/backup";
import { createRestore, STARTED_CLEAN_TEXT, VAULT_NOT_RESTORED } from "../server/restore";
import type { App } from "../server/types";

interface Options {
  answers?: Array<ConfirmResult | ((q: ConfirmQuestion) => ConfirmResult)>;
  modules?: Array<{ id: string; restore?: () => void | Promise<void> }>;
  journal?: boolean;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  setBaselineMode("clean");
});

function setup(o: Options = {}) {
  const home = mkdtempSync(join(tmpdir(), "kd-restore-"));
  dirs.push(home);
  const db: Db = openDb(":memory:");
  db.exec("create table app_state (key text primary key, value text)");
  db.exec("create table runtime_state (key text primary key, value text, updated_at integer)");
  db.run("insert into app_state values ('shutdown.clean', 'false'), ('unclean_count', '2')");
  if (o.journal) db.run("insert into runtime_state values ('explorer.journal.a', '{}', 1)");
  const asked: ConfirmQuestion[] = [];
  const toasts: string[] = [];
  const vault = new Map<string, string>();
  const queue = [...(o.answers ?? [])];
  const calls: string[] = [];
  const app = {
    home,
    log: () => ({ error() {}, warn() {}, info() {}, debug() {} }),
    db: () => db,
    registry: {
      modules: (o.modules ?? []).map((m) => ({
        id: m.id,
        restore: m.restore ? async () => { calls.push(m.id); await m.restore?.(); } : undefined,
      })),
    },
    platform: { vault: { set: (k: string, v: string) => void vault.set(k, v) } },
    notifier: { notify: (_view: string, t: { body: string }) => void toasts.push(t.body) },
    confirm: {
      ask: async (q: ConfirmQuestion) => {
        asked.push(q);
        const next = queue.shift() ?? { ok: false };
        return typeof next === "function" ? next(q) : next;
      },
    },
  } as unknown as App;
  const restore = createRestore(app);
  const ctx = (decision: HookContext["decision"]) => ({ db, decision, uncleanCount: 1 }) as HookContext;
  const count = () => db.get<{ value: string }>("select value from app_state where key = 'unclean_count'")?.value;
  return { app, db, home, restore, ctx, asked, toasts, vault, calls, count };
}

describe("baseline", () => {
  test("the three decisions reach the collectors", () => {
    const { restore, ctx } = setup();
    for (const d of ["clean", "restore", "ask"] as const) {
      restore.baseline(ctx(d));
      expect(baselineMode()).toBe(d);
    }
  });
});

describe("askCrashLoop", () => {
  test("asks the spec question with Restore and Start clean, required", async () => {
    const { restore, ctx, asked } = setup({ answers: [{ ok: true }] });
    await restore.askCrashLoop(ctx("ask"));
    expect(asked[0]).toMatchObject({ message: CRASH_LOOP_QUESTION, ok: "Restore", alt: { label: "Start clean" }, required: true });
  });

  test("Restore: collectors restore, unclean_count 0, modules restored", async () => {
    const { restore, ctx, calls, count } = setup({ answers: [{ ok: true }], modules: [{ id: "agents", restore() {} }] });
    setBaselineMode("ask");
    await restore.askCrashLoop(ctx("ask"));
    expect(baselineMode()).toBe("restore");
    expect(count()).toBe("0");
    expect(calls).toEqual(["agents"]);
  });

  test("Start clean: collectors clean, nothing restored, journal toast", async () => {
    const { restore, ctx, calls, count, toasts } = setup({
      answers: [{ ok: true, choice: "alt" }],
      modules: [{ id: "agents", restore() {} }],
      journal: true,
    });
    setBaselineMode("ask");
    await restore.askCrashLoop(ctx("ask"));
    expect(baselineMode()).toBe("clean");
    expect(count()).toBe("0");
    expect(calls).toEqual([]);
    expect(toasts).toEqual([STARTED_CLEAN_TEXT]);
  });

  test("Start clean drops browser tabs, step rows and baselines, keeps the journal", async () => {
    const { restore, ctx, db } = setup({ answers: [{ ok: true, choice: "alt" }], journal: true });
    db.exec("create table browser_step (id integer primary key)");
    db.run("insert into browser_step values (1)");
    db.run("insert into runtime_state values ('browser.tabs', '{}', 1), ('collector.baseline.x', '{}', 1)");
    await restore.askCrashLoop(ctx("ask"));
    expect(db.all("select key from runtime_state")).toEqual([{ key: "explorer.journal.a" }]);
    expect(db.get<{ n: number }>("select count(*) as n from browser_step")?.n).toBe(0);
  });

  test("Start clean without journal rows: no toast", async () => {
    const { restore, ctx, toasts } = setup({ answers: [{ ok: true, choice: "alt" }] });
    await restore.askCrashLoop(ctx("ask"));
    expect(toasts).toEqual([]);
  });

  test("no window or a closed window: nothing changes", async () => {
    for (const answer of [{ ok: false, reason: "noWindow" as const }, { ok: false }]) {
      const { restore, ctx, count, calls } = setup({ answers: [answer], modules: [{ id: "agents", restore() {} }] });
      setBaselineMode("ask");
      await restore.askCrashLoop(ctx("ask"));
      expect(baselineMode()).toBe("ask");
      expect(count()).toBe("2");
      expect(calls).toEqual([]);
    }
  });
});

describe("restore", () => {
  test("runs every module in order and shows no toast when all work", async () => {
    const { restore, ctx, calls, toasts } = setup({
      modules: [{ id: "a", restore() {} }, { id: "none" }, { id: "b", restore() {} }],
    });
    await restore.restore(ctx("restore"));
    expect(calls).toEqual(["a", "b"]);
    expect(toasts).toEqual([]);
  });

  test("a module that throws is skipped, the rest run, one toast names all failures", async () => {
    const { restore, ctx, calls, toasts } = setup({
      modules: [
        { id: "a", restore() { throw new Error("x"); } },
        { id: "b", restore() {} },
        { id: "c", async restore() { throw new Error("y"); } },
      ],
    });
    await restore.restore(ctx("restore"));
    expect(calls).toEqual(["a", "b", "c"]);
    expect(toasts).toEqual(["Kedalion closed unexpectedly. Not restored: a, c."]);
  });
});

describe("vault passphrase", () => {
  const stage = (home: string, values: Record<string, string>, pass: string) => {
    mkdirSync(join(home, "restore.vault"), { recursive: true });
    writeFileSync(join(home, "restore.vault", "vault.kdvault"), JSON.stringify(encryptVault(values, pass)));
  };

  test("nothing staged: no question", async () => {
    const { restore, asked } = setup();
    await restore.askVault();
    expect(asked).toEqual([]);
  });

  test("right passphrase merges the secrets and deletes the folder", async () => {
    const { restore, home, asked, vault, toasts } = setup({ answers: [{ ok: true, value: "pw" }] });
    stage(home, { ref1: "v1" }, "pw");
    await restore.askVault();
    expect(asked[0]?.input).toBe("passphrase");
    expect(vault.get("ref1")).toBe("v1");
    expect(existsSync(join(home, "restore.vault"))).toBe(false);
    expect(toasts).toEqual([]);
  });

  test("a wrong passphrase asks again and counts the tries", async () => {
    const { restore, home, asked, vault } = setup({
      answers: [{ ok: true, value: "bad" }, { ok: true, value: "pw" }],
    });
    stage(home, { r: "v" }, "pw");
    await restore.askVault();
    expect(asked[1]?.message).toBe("Wrong passphrase. 2 tries left.");
    expect(vault.get("r")).toBe("v");
  });

  test("three wrong passphrases delete the folder and show the result text", async () => {
    const bad = { ok: true, value: "bad" };
    const { restore, home, asked, vault, toasts } = setup({ answers: [bad, bad, bad] });
    stage(home, { r: "v" }, "pw");
    await restore.askVault();
    expect(asked).toHaveLength(3);
    expect(vault.size).toBe(0);
    expect(existsSync(join(home, "restore.vault"))).toBe(false);
    expect(toasts).toEqual([VAULT_NOT_RESTORED]);
  });

  test("cancel deletes the folder; noWindow keeps it", async () => {
    const a = setup({ answers: [{ ok: false }] });
    stage(a.home, { r: "v" }, "pw");
    await a.restore.askVault();
    expect(existsSync(join(a.home, "restore.vault"))).toBe(false);
    expect(a.toasts).toEqual([VAULT_NOT_RESTORED]);

    const b = setup({ answers: [{ ok: false, reason: "noWindow" }] });
    stage(b.home, { r: "v" }, "pw");
    await b.restore.askVault();
    expect(existsSync(join(b.home, "restore.vault"))).toBe(true);
    expect(b.toasts).toEqual([]);
  });

  test("asked once per process", async () => {
    const { restore, home, asked } = setup({ answers: [{ ok: false, reason: "noWindow" }] });
    stage(home, { r: "v" }, "pw");
    await restore.askVault();
    await restore.askVault();
    expect(asked).toHaveLength(1);
  });
});
