import { expect, test } from "bun:test";
import { decide, readFlags, writeStart } from "../src/crash";
import type { Db } from "../src/ports";

function fakeDb(rows: Record<string, string> | null): Db & { rows: Record<string, string> } {
  const store = rows ?? {};
  return {
    rows: store,
    exec() {},
    run(_sql, params) {
      store[params![0] as string] = params![1] as string;
      return { changes: 1, lastInsertRowid: 0 };
    },
    get<T>(_sql: string, params?: unknown[]) {
      if (rows === null) throw new Error("no such table: app_state");
      const v = store[params![0] as string];
      return (v === undefined ? undefined : { value: v }) as T | undefined;
    },
    all: () => [],
    transaction: (fn) => fn(),
    close() {},
  };
}

test("clean exit, first start", () => {
  expect(decide({ clean: true, uncleanCount: 5 })).toEqual({ decision: "clean", uncleanCount: 0 });
  expect(decide({})).toEqual({ decision: "clean", uncleanCount: 0 });
});

test("unclean os exit keeps the count and restores", () => {
  expect(decide({ clean: false, reason: "os", uncleanCount: 1 })).toEqual({ decision: "restore", uncleanCount: 1 });
});

test("unclean other: restore on 1, ask on 2+", () => {
  expect(decide({ clean: false, reason: null, uncleanCount: 0 })).toEqual({ decision: "restore", uncleanCount: 1 });
  expect(decide({ clean: false, reason: "user", uncleanCount: 1 })).toEqual({ decision: "ask", uncleanCount: 2 });
  expect(decide({ clean: false, uncleanCount: 4 })).toEqual({ decision: "ask", uncleanCount: 5 });
});

test("readFlags and writeStart", () => {
  const db = fakeDb({ "shutdown.clean": "false", "shutdown.reason": "os", unclean_count: "3" });
  expect(readFlags(db)).toEqual({ clean: false, reason: "os", uncleanCount: 3 });
  writeStart(db, 4);
  expect(db.rows["shutdown.clean"]).toBe("false");
  expect(db.rows["shutdown.reason"]).toBe("");
  expect(db.rows["unclean_count"]).toBe("4");
});

test("missing table or keys read clean", () => {
  expect(decide(readFlags(fakeDb(null)))).toEqual({ decision: "clean", uncleanCount: 0 });
  expect(decide(readFlags(fakeDb({})))).toEqual({ decision: "clean", uncleanCount: 0 });
});
