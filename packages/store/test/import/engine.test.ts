import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "@kedalion/core/ports";
import type { Counts, ImportContext, ImportSource } from "../../src/import/types";
import { fakeVault, importDb, importOptions, markPending, runRows, tempHome, type TempHome } from "./helpers";

const settingsPath = "../../src/import/settings";
const realSettings = { ...(await import(settingsPath)) };
let finishCalls = 0;
let finishFails = false;
let secrets = { values: new Map<string, string>(), unreadable: [] as string[], corrupt: false };
mock.module(settingsPath, () => ({
  ...realSettings,
  readOldSecrets: () => secrets,
  readSeed: () => ({}),
  finishConfig: async () => {
    finishCalls++;
    if (finishFails) throw new Error("schema");
  },
}));
afterAll(() => {
  mock.module(settingsPath, () => realSettings);
});

const { importState, markImport, runPendingImport } = await import("../../src/import/engine");

let t: TempHome;
let db: Db;
beforeEach(() => {
  t = tempHome();
  db = importDb(t.home);
  finishCalls = 0;
  finishFails = false;
  secrets = { values: new Map(), unreadable: [], corrupt: false };
});
afterEach(() => {
  db.close();
  t.cleanup();
});

function source(id: string, writes: string[], over: Partial<ImportSource> = {}): ImportSource {
  return {
    id,
    file: `${id}.json`,
    prepare: (json: unknown) => (): Counts => {
      writes.push(id);
      db.run("create table if not exists out (v text)");
      db.run("insert into out values (?)", [JSON.stringify(json)]);
      return { read: 1, written: 1, skipped: 0 };
    },
    ...over,
  };
}

const outRows = () => db.get<{ n: number }>("select count(*) as n from out")?.n ?? 0;

describe("runPendingImport", () => {
  test("nothing pending does not run", async () => {
    expect(await runPendingImport(importOptions(db, t.home, []))).toEqual({ ran: false, reason: "none" });
  });

  test("second run writes nothing", async () => {
    t.write("a.json", { x: 1 });
    const writes: string[] = [];
    const opts = importOptions(db, t.home, [source("a", writes)]);
    markPending(db);
    const first = await runPendingImport(opts);
    expect(first.ran && first.report.sources[0]).toMatchObject({ source: "a", read: 1, written: 1 });
    expect(importState(db).pending).toBe(false);
    markImport(db, {});
    await runPendingImport(opts);
    expect(writes).toEqual(["a"]);
    expect(runRows(db)).toHaveLength(1);
    expect(outRows()).toBe(1);
  });

  test("ids of a skipped source are still known on a later run", async () => {
    t.write("a.json", { x: 1 });
    t.write("b.json", { x: 1 });
    const seen: (string | undefined)[] = [];
    const sources: ImportSource[] = [
      {
        id: "a",
        file: "a.json",
        prepare: (_json, ctx) => {
          ctx.ids.set("connection", "old", "new");
          return () => ({ read: 1, written: 1, skipped: 0 });
        },
      },
      {
        id: "b",
        file: "b.json",
        prepare: (_json, ctx) => () => {
          seen.push(ctx.ids.get("connection", "old"));
          return { read: 1, written: 1, skipped: 0 };
        },
      },
    ];
    markPending(db);
    await runPendingImport(importOptions(db, t.home, sources));
    t.write("b.json", { x: 2 });
    markImport(db, {});
    await runPendingImport(importOptions(db, t.home, sources));
    expect(seen).toEqual(["new", "new"]);
  });

  test("changed hash re-imports", async () => {
    t.write("a.json", { x: 1 });
    const writes: string[] = [];
    const opts = importOptions(db, t.home, [source("a", writes)]);
    markPending(db);
    await runPendingImport(opts);
    t.write("a.json", { x: 2 });
    markImport(db, {});
    await runPendingImport(opts);
    expect(writes).toEqual(["a", "a"]);
    expect(runRows(db)).toHaveLength(2);
  });

  test("a failing source leaves no rows and the run continues", async () => {
    t.write("bad.json", {});
    t.write("good.json", {});
    const bad = source("bad", [], {
      prepare: () => () => {
        db.run("create table if not exists out (v text)");
        db.run("insert into out values ('bad')");
        throw new Error("boom");
      },
    });
    markPending(db);
    const res = await runPendingImport(importOptions(db, t.home, [bad, source("good", [])]));
    expect(runRows(db).map((r) => r.source)).toEqual(["good"]);
    expect(outRows()).toBe(1);
    expect(res.ran && res.report.dropped[0]?.path).toBe("bad");
  });

  test("a throwing prepare is reported and skipped", async () => {
    t.write("a.json", {});
    markPending(db);
    const res = await runPendingImport(
      importOptions(db, t.home, [source("a", [], { prepare: () => Promise.reject(new Error("no")) })]),
    );
    expect(runRows(db)).toEqual([]);
    expect(res.ran && res.report.dropped).toHaveLength(1);
  });

  test("missing file counts 0 and corrupt JSON is dropped", async () => {
    t.write("corrupt.json", "{nope");
    markPending(db);
    const res = await runPendingImport(importOptions(db, t.home, [source("missing", []), source("corrupt", [])]));
    if (!res.ran) throw new Error("did not run");
    expect(res.report.sources.map((s) => [s.source, s.read, s.written])).toEqual([["missing", 0, 0], ["corrupt", 0, 0]]);
    expect(res.report.dropped.map((d) => d.path)).toEqual(["corrupt"]);
    expect(runRows(db)).toEqual([]);
  });

  test("attempts stop at 2", async () => {
    t.write("a.json", {});
    const failing = source("a", [], { prepare: () => () => { throw new Error("x"); } });
    markPending(db, { "import.attempts": "0" });
    finishFails = true;
    const opts = importOptions(db, t.home, [failing]);
    await runPendingImport(opts);
    expect(importState(db)).toMatchObject({ pending: true, attempts: 1 });
    await runPendingImport(opts);
    expect(importState(db).attempts).toBe(2);
    expect(await runPendingImport(opts)).toEqual({ ran: false, reason: "attempts" });
    expect(importState(db).attempts).toBe(2);
  });

  test("attempt is committed before the first read", async () => {
    t.write("a.json", {});
    markPending(db);
    let seen = -1;
    const probe = source("a", [], {
      prepare: () => {
        seen = importState(db).attempts;
        return () => ({ read: 0, written: 0, skipped: 0 });
      },
    });
    await runPendingImport(importOptions(db, t.home, [probe]));
    expect(seen).toBe(1);
    expect(importState(db).attempts).toBe(0);
  });

  test("config sources get their row only after finishConfig", async () => {
    t.write("c.json", {});
    const cfg = source("c", [], { config: true });
    markPending(db);
    finishFails = true;
    await runPendingImport(importOptions(db, t.home, [cfg]));
    expect(runRows(db)).toEqual([]);
    expect(importState(db).pending).toBe(true);
    markImport(db, {});
    finishFails = false;
    await runPendingImport(importOptions(db, t.home, [cfg]));
    expect(runRows(db).map((r) => r.source)).toEqual(["c"]);
    expect(finishCalls).toBe(2);
  });

  test("reads from import.from and shares the id map and drops", async () => {
    const other = tempHome("kd-from-");
    try {
      other.write("a.json", { y: 1 });
      const seenCtx: ImportContext[] = [];
      const a = source("a", [], {
        prepare: (_j, ctx) => {
          seenCtx.push(ctx);
          ctx.ids.set("project", "old", "new");
          ctx.drop("a:x", "not a setting");
          return () => ({ read: 1, written: 0, skipped: 1 });
        },
      });
      markPending(db, { "import.from": other.home });
      const res = await runPendingImport(importOptions(db, t.home, [a]));
      expect(seenCtx[0]?.from).toBe(other.home);
      expect(seenCtx[0]?.ids.get("project", "old")).toBe("new");
      expect(seenCtx[0]?.newId()).toMatch(/^[0-9a-f]{12}$/);
      expect(res.ran && res.report.dropped).toEqual([{ path: "a:x", message: "not a setting" }]);
    } finally {
      other.cleanup();
    }
  });

  test("secrets are copied under their ref and unreadable ones reported without values", async () => {
    secrets = { values: new Map([["conn:a:password", "s3cret"]]), unreadable: ["conn:b:password"], corrupt: false };
    markPending(db);
    const vault = fakeVault();
    const res = await runPendingImport(importOptions(db, t.home, [], { vault }));
    expect(vault.items.get("conn:a:password")).toBe("s3cret");
    if (!res.ran) throw new Error("did not run");
    expect(res.report.unreadableSecrets).toBe(1);
    expect(res.report.dropped).toEqual([{ path: "secrets.json:conn:b:password", message: "could not be decrypted" }]);
    const file = readFileSync(join(t.home, "migration-report.json"), "utf8");
    expect(file).not.toContain("s3cret");
  });

  test("writes the report file", async () => {
    markPending(db);
    await runPendingImport(importOptions(db, t.home, []));
    expect(existsSync(join(t.home, "migration-report.json"))).toBe(true);
  });
});

describe("final and force", () => {
  test("a final run is recorded and later import refuses without force", async () => {
    expect(markImport(db, { final: true })).toEqual({ ok: true });
    const res = await runPendingImport(importOptions(db, t.home, []));
    expect(res.ran && res.report.final).toBe(true);
    expect(importState(db).final).toBe(true);
    const refused = markImport(db, {});
    expect(refused.ok).toBe(false);
    expect(importState(db).pending).toBe(false);
    expect(markImport(db, { force: true })).toEqual({ ok: true });
    expect(importState(db).pending).toBe(true);
  });

  test("--final --force re-imports only changed sources", async () => {
    t.write("a.json", { v: 1 });
    t.write("b.json", { v: 1 });
    const writes: string[] = [];
    const sources = [source("a", writes), source("b", writes)];
    markImport(db, { final: true });
    await runPendingImport(importOptions(db, t.home, sources));
    t.write("b.json", { v: 2 });
    expect(markImport(db, { final: true, force: true })).toEqual({ ok: true });
    await runPendingImport(importOptions(db, t.home, sources));
    expect(writes).toEqual(["a", "b", "b"]);
  });

  test("markImport resets attempts and keeps from", () => {
    markPending(db, { "import.attempts": "2" });
    markImport(db, { from: "X" });
    expect(importState(db)).toMatchObject({ attempts: 0, from: "X", pending: true, markFinal: false });
  });

  test("a db without app_state reads as nothing pending", () => {
    const bare = { get: () => { throw new Error("no such table"); } } as unknown as Db;
    expect(importState(bare).pending).toBe(false);
  });
});
