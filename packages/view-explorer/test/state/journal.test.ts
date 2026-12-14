import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createJournalWriter, type JournalRow } from "../../src/state/journal";

const real = { setInterval, clearInterval };
let tick: (() => void) | undefined;

beforeEach(() => {
  globalThis.setInterval = ((fn: () => void) => ((tick = fn), 1)) as never;
  globalThis.clearInterval = (() => void (tick = undefined)) as never;
});
afterEach(() => Object.assign(globalThis, real));

const settle = () => new Promise<void>((r) => setTimeout(r, 0));

function setup() {
  const calls: [string, any][] = [];
  const notices: string[] = [];
  const id = {};
  const rows: JournalRow[] = [{ id, tabId: "t1", name: "a.txt", data: { project: "p1", path: "a.txt", draft: "one" } }];
  let failing = false;
  const journal = createJournalWriter(
    {
      call: (async (name: string, input: unknown) => {
        calls.push([name, input]);
        if (failing) throw new Error("down");
        return { ok: true };
      }) as never,
      now: () => 7,
      notify: { notice: (t) => void notices.push(t), errorBar: () => {} },
    },
    () => rows,
  );
  return { journal, rows, id, calls, notices, fail: (v: boolean) => (failing = v) };
}

describe("journal writer", () => {
  test("puts changed rows only, and retries a failed one", async () => {
    const s = setup();
    s.fail(true);
    tick!();
    await settle();
    s.fail(false);
    tick!();
    tick!();
    await settle();
    expect(s.calls).toHaveLength(2);
    expect(s.calls[1]).toEqual(["explorer.journal.put", { tabId: "t1", entry: { project: "p1", path: "a.txt", draft: "one", tabId: "t1", savedAt: 7 } }]);
    s.rows[0]!.data.draft = "two";
    tick!();
    await settle();
    expect(s.calls).toHaveLength(3);
  });

  test("a draft over the limit is kept out and named once", async () => {
    const s = setup();
    tick!();
    s.rows[0]!.data.draft = "x".repeat(5_000_001);
    tick!();
    tick!();
    await settle();
    expect(s.calls.map(([n]) => n)).toEqual(["explorer.journal.put", "explorer.journal.delete"]);
    expect(s.notices).toHaveLength(1);
    expect(s.notices[0]).toContain("a.txt");
  });

  test("flush sends at once; discard deletes the rows and stops", async () => {
    const s = setup();
    await s.journal.flush();
    expect(s.calls.map(([n]) => n)).toEqual(["explorer.journal.put"]);
    await s.journal.flush({ discard: true });
    expect(s.calls.at(-1)).toEqual(["explorer.journal.delete", { tabId: "t1" }]);
    expect(tick).toBeUndefined();
    await s.journal.flush();
    expect(s.calls).toHaveLength(2);
  });
});
