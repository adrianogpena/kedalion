import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations } from "../../src/ext/g5";
import { createIndexer, runScan, writeLedger, type WorkerLike } from "../../src/ext/g12";
import type { MainToWorker, WorkerToMain } from "../../src/types";

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const user = (text: string, cwd = "C:\\proj") => line({ type: "user", cwd, message: { role: "user", content: text } });
const asst = (id: string, input: number, output = 1, ts = "2026-12-01T10:00:00Z") =>
  line({ type: "assistant", timestamp: ts, message: { id, model: "claude-sonnet-4", usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 5 } } });

function setup() {
  const db = openDb(":memory:");
  for (const m of agentsMigrations) m.up(db);
  const root = mkdtempSync(join(tmpdir(), "idx-"));
  const dir = (name: string) => {
    const d = join(root, name);
    mkdirSync(join(d, "projects", "C--proj"), { recursive: true });
    return d;
  };
  const put = (acc: string, id: string, text: string, mtimeSec?: number) => {
    const f = join(root, acc, "projects", "C--proj", `${id}.jsonl`);
    writeFileSync(f, text);
    if (mtimeSec) utimesSync(f, mtimeSec, mtimeSec);
    return f;
  };
  const a = dir("a");
  const b = dir("b");
  const base = { accounts: [{ id: "a", dir: a }], projects: [{ path: "C:\\proj" }], quick: false, now: () => new Date(2026, 11, 10, 12).getTime() };
  return { db, root, a, b, put, base, done: () => rmSync(root, { recursive: true, force: true }) };
}

describe("runScan", () => {
  test("only changed files are reparsed, vanished files drop cache rows but keep the ledger", async () => {
    const s = setup();
    const f1 = s.put("a", "s1", user("hello") + asst("m1", 10));
    s.put("a", "s2", user("two") + asst("m2", 20));
    const r1 = await runScan(s.db, s.base);
    expect(r1).toEqual({ changedFiles: 2, vanished: 0, complete: true });
    expect(await runScan(s.db, s.base)).toEqual({ changedFiles: 0, vanished: 0, complete: true });
    expect(s.db.get<{ project: string }>("SELECT project FROM session WHERE id='s1'")?.project).toBe("C:\\proj");
    writeFileSync(f1, user("hello") + asst("m1", 10) + asst("m3", 7));
    const r3 = await runScan(s.db, s.base);
    expect(r3.changedFiles).toBe(1);
    expect(s.db.all("SELECT * FROM usage_message").length).toBe(3);
    rmSync(f1);
    const r4 = await runScan(s.db, s.base);
    expect(r4.vanished).toBe(1);
    expect(s.db.all("SELECT * FROM session").length).toBe(1);
    expect(s.db.all("SELECT * FROM usage_message WHERE session='s1'").length).toBe(2);
    s.done();
  });

  test("quick scan skips tallies, the full scan fills them", async () => {
    const s = setup();
    s.put("a", "s1", user("hi") + asst("m1", 10));
    await runScan(s.db, { ...s.base, quick: true });
    expect(s.db.get<{ tokens: string | null }>("SELECT tokens FROM session")?.tokens).toBeNull();
    expect(s.db.all("SELECT * FROM usage_message").length).toBe(0);
    const r = await runScan(s.db, s.base);
    expect(r.changedFiles).toBe(1);
    expect(JSON.parse(s.db.get<{ tokens: string }>("SELECT tokens FROM session")!.tokens).tokens).toBe(16);
    s.done();
  });

  test("duplicate id across accounts keeps both cache rows and counts usage once", async () => {
    const s = setup();
    const text = user("dup") + asst("m1", 10);
    s.put("a", "same", text, 1000);
    s.put("b", "same", text, 2000);
    await runScan(s.db, { ...s.base, accounts: [{ id: "a", dir: s.a }, { id: "b", dir: s.b }] });
    expect(s.db.all("SELECT * FROM session WHERE id='same'").length).toBe(2);
    expect(s.db.all("SELECT * FROM usage_message").length).toBe(2);
    s.done();
  });

  test("subagent files feed the ledger of the parent session", async () => {
    const s = setup();
    const f = s.put("a", "s1", user("hi") + asst("m1", 10));
    const sub = join(f.slice(0, -6), "subagents");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, "agent-x.jsonl"), asst("sub1", 3));
    await runScan(s.db, s.base);
    expect(s.db.get<{ session: string }>("SELECT session FROM usage_message WHERE msg_id='sub1'")?.session).toBe("s1");
    s.done();
  });
});

describe("writeLedger", () => {
  const now = new Date(2026, 11, 10, 12).getTime();
  const rec = (msgId: string, input: number, ts = now) => ({ msgId, ts, project: "p", model: "m", input, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 });

  test("usage_day is booked at the day of the message time", () => {
    const db = openDb(":memory:");
    for (const m of agentsMigrations) m.up(db);
    writeLedger(db, "f", "s1", "acc", [rec("m1", 10, new Date(2026, 11, 1, 12).getTime())], now);
    expect(db.all<{ day: string }>("SELECT day FROM usage_day")).toEqual([{ day: "2026-12-01" }]);
  });

  test("first file wins, same session replaces, usage_day moves by the delta", () => {
    const db = openDb(":memory:");
    for (const m of agentsMigrations) m.up(db);
    writeLedger(db, "f", "s1", "acc", [rec("m1", 10)], now);
    writeLedger(db, "f2", "s2", "acc", [rec("m1", 99)], now);
    expect(db.get<{ session: string; input: number }>("SELECT session, input FROM usage_message")).toEqual({ session: "s1", input: 10 });
    expect(db.get<{ input: number }>("SELECT input FROM usage_day")?.input).toBe(10);
    writeLedger(db, "f", "s1", "acc", [rec("m1", 25)], now);
    expect(db.get<{ input: number }>("SELECT input FROM usage_message")?.input).toBe(25);
    const days = db.all<{ day: string; input: number }>("SELECT day, input FROM usage_day");
    expect(days).toEqual([{ day: "2026-12-10", input: 25 }]);
  });
});

function fakeWorker() {
  const posted: MainToWorker[] = [];
  const w: WorkerLike & { posted: MainToWorker[]; terminated: boolean } = {
    posted,
    terminated: false,
    onmessage: null,
    onerror: null,
    postMessage: (m) => void posted.push(m),
    terminate() {
      w.terminated = true;
    },
  };
  return w;
}

describe("createIndexer", () => {
  const init: Extract<MainToWorker, { type: "init" }> = { type: "init", dbFile: "x", home: "h", accounts: [] };

  test("restart re-posts init and the last snapshot, forwards messages", () => {
    const workers: ReturnType<typeof fakeWorker>[] = [];
    const ix = createIndexer({ makeWorker: () => (workers.push(fakeWorker()), workers.at(-1)!), now: () => 0 });
    const got: WorkerToMain[] = [];
    ix.onMessage((m) => got.push(m));
    ix.start(init);
    const snap = { type: "snapshot", snapshot: { currency: "EUR" } } as unknown as MainToWorker;
    ix.post(snap);
    workers[0]!.onmessage?.({ data: { type: "ready" } });
    expect(got).toEqual([{ type: "ready" }]);
    workers[0]!.onerror?.(new Error("x"));
    expect(workers[0]!.terminated).toBe(true);
    expect(workers.length).toBe(2);
    expect(workers[1]!.posted).toEqual([init, snap]);
    expect(ix.down()).toBe(false);
  });

  test("down after 3 failures within 60 s, onDown once", () => {
    const workers: ReturnType<typeof fakeWorker>[] = [];
    let t = 0;
    let downs = 0;
    const ix = createIndexer({ makeWorker: () => (workers.push(fakeWorker()), workers.at(-1)!), now: () => t, onDown: () => downs++ });
    ix.start(init);
    workers.at(-1)!.onerror?.(1);
    t = 20_000;
    workers.at(-1)!.onerror?.(1);
    t = 40_000;
    workers.at(-1)!.onerror?.(1);
    expect(ix.down()).toBe(true);
    expect(downs).toBe(1);
    expect(workers.length).toBe(3);
    ix.post({ type: "scan", quick: true });
    expect(workers.at(-1)!.posted.some((m) => m.type === "scan")).toBe(false);
  });

  test("failures spread over more than 60 s do not take it down", () => {
    const workers: ReturnType<typeof fakeWorker>[] = [];
    let t = 0;
    const ix = createIndexer({ makeWorker: () => (workers.push(fakeWorker()), workers.at(-1)!), now: () => t });
    ix.start(init);
    for (let i = 0; i < 5; i++) {
      t += 40_000;
      workers.at(-1)!.onerror?.(1);
    }
    expect(ix.down()).toBe(false);
  });
});
