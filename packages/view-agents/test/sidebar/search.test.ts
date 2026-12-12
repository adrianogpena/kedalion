import { expect, test } from "bun:test";
import type { SearchLine } from "@kedalion/contract/agents";
import { createCtx } from "../../src/ctx";
import { createAgentsStore } from "../../src/state/store";
import { createSearch, type SearchTimers } from "../../src/sidebar/search";

function setup() {
  const queued: Array<{ fn: () => void; ms: number; live: boolean }> = [];
  const timers: SearchTimers = {
    set: (fn, ms) => {
      const t = { fn, ms, live: true };
      queued.push(t);
      return t;
    },
    clear: (h) => {
      (h as { live: boolean }).live = false;
    },
  };
  const calls: Array<{ q: string; onLine: (l: SearchLine) => void; signal?: AbortSignal; end: () => void; fail: () => void }> = [];
  const ctx = {
    ...createCtx(createAgentsStore({ onTopic: () => () => {}, call: (async () => ({})) as never })),
    search: (q: string, onLine: (l: SearchLine) => void, signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ q, onLine, signal, end: resolve, fail: () => reject(new Error("x")) });
      }),
  };
  let failed = 0;
  const search = createSearch(ctx, { delay: 250, timers, onFail: () => failed++ });
  const fire = () => {
    for (const t of queued) if (t.live) {
      t.live = false;
      t.fn();
    }
  };
  return { search, calls, queued, fire, failures: () => failed };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

test("typing is debounced: only the last needle starts a stream", () => {
  const { search, calls, queued, fire } = setup();
  search.run("a");
  search.run("ab");
  search.run("abc");
  expect(queued.filter((t) => t.live)).toHaveLength(1);
  expect(queued[0]!.ms).toBe(250);
  expect(calls).toHaveLength(0);
  expect(search.state.get().status).toBe("searching");
  fire();
  expect(calls.map((c) => c.q)).toEqual(["abc"]);
});

test("stream lines fill the hits, the end marks done", async () => {
  const { search, calls, fire } = setup();
  search.run("needle");
  fire();
  calls[0]!.onLine({ sessionId: "s1", snippet: "one" });
  calls[0]!.onLine({ sessionId: "s2", snippet: "two" });
  expect(search.state.get().status).toBe("searching");
  expect([...search.state.get().hits]).toEqual([
    ["s1", "one"],
    ["s2", "two"],
  ]);
  calls[0]!.end();
  await tick();
  expect(search.state.get().status).toBe("done");
  expect(search.state.get().hits.size).toBe(2);
});

test("a new search aborts the running one and ignores its late lines", async () => {
  const { search, calls, fire } = setup();
  search.run("first");
  fire();
  search.run("second");
  expect(calls[0]!.signal!.aborted).toBe(true);
  fire();
  calls[0]!.onLine({ sessionId: "old", snippet: "x" });
  calls[0]!.end();
  await tick();
  expect(search.state.get().needle).toBe("second");
  expect(search.state.get().hits.size).toBe(0);
  expect(search.state.get().status).toBe("searching");
});

test("a failed stream sets failed and reports once", async () => {
  const { search, calls, fire, failures } = setup();
  search.run("x");
  fire();
  calls[0]!.fail();
  await tick();
  expect(search.state.get().status).toBe("failed");
  expect(failures()).toBe(1);
});

test("an empty needle resets without a stream; cancel aborts", () => {
  const { search, calls, fire } = setup();
  search.run("x");
  fire();
  search.run("");
  expect(search.state.get().status).toBe("idle");
  expect(calls[0]!.signal!.aborted).toBe(true);
  search.run("y");
  search.cancel();
  fire();
  expect(calls).toHaveLength(1);
});
