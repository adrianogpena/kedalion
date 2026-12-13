import { expect, test } from "bun:test";
import type { SearchHit } from "@kedalion/contract/explorer";
import { signal } from "../../../ui/src/core/signal";
import type { ExplorerStream } from "../../src/api";
import { createNames } from "../../src/state/names";
import type { ChangeEvent } from "../../src/types";

interface Run {
  input: { root: string; exclude: string[] };
  signal: AbortSignal;
  line(path: string): void;
  end(): void;
  fail(message: string): void;
}

function setup() {
  let time = 1000;
  let listener: ((e: ChangeEvent) => void) | undefined;
  const runs: Run[] = [];
  const exclude = signal<string[]>(["node_modules"]);
  const stream = ((_name: string, input: Run["input"], onLine: (hit: SearchHit) => void, abort: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      runs.push({
        input,
        signal: abort,
        line: (path) => onLine({ path, kind: "file" }),
        end: resolve,
        fail: (message) => reject(new Error(message)),
      });
    })) as unknown as ExplorerStream;
  const names = createNames(
    { stream, setting: <T>() => exclude.get() as T, now: () => time },
    {
      on: (fn) => {
        listener = fn;
        return () => (listener = undefined);
      },
    },
  );
  const load = async (path: string) => {
    const done = names.ensure("p");
    runs.at(-1)!.line(path);
    runs.at(-1)!.end();
    await done;
  };
  return {
    names,
    runs,
    exclude,
    load,
    paths: () => names.of("p").get().entries.map((e) => e.path),
    change: (e: Partial<ChangeEvent>) => listener?.({ project: "p", changes: [], reload: false, ...e }),
    pass: (ms: number) => (time += ms),
  };
}

test("the list updates at the end of one stream per project", async () => {
  const t = setup();
  const first = t.names.ensure("p");
  const second = t.names.ensure("p");
  expect(t.runs).toHaveLength(1);
  expect(t.runs[0]!.input).toEqual({ root: "p", exclude: ["node_modules"] });
  t.runs[0]!.line("a");
  expect(t.names.of("p").get()).toEqual({ entries: [], at: 0, loading: true });
  t.runs[0]!.end();
  await Promise.all([first, second]);
  expect(t.names.of("p").get()).toEqual({ entries: [{ path: "a", kind: "file" }], at: 1000, loading: false });
});

test("fresh for 30 s; only structural changes and reloads make it stale", async () => {
  const t = setup();
  await t.load("a");
  t.change({ changes: [{ path: "a", kind: "changed" }] });
  t.pass(29_999);
  await t.names.ensure("p");
  expect(t.runs).toHaveLength(1);
  t.pass(1);
  await t.load("b");
  expect(t.runs).toHaveLength(2);
  for (const kind of ["created", "deleted", "renamed"] as const) {
    t.change({ changes: [{ path: "x", kind }] });
    await t.load(kind);
    expect(t.paths()).toEqual([kind]);
  }
  t.change({ reload: true });
  await t.load("r");
  expect(t.runs).toHaveLength(6);
});

test("a change during a stream leaves the result stale", async () => {
  const t = setup();
  const done = t.names.ensure("p");
  t.change({ reload: true });
  t.runs[0]!.end();
  await done;
  await t.load("b");
  expect(t.runs).toHaveLength(2);
});

test("a failure keeps the old list, sets error and is retried", async () => {
  const t = setup();
  await t.load("a");
  t.pass(30_000);
  const done = t.names.ensure("p");
  t.runs[1]!.fail("no access");
  await done;
  expect(t.names.of("p").get()).toMatchObject({ at: 1000, loading: false, error: "no access" });
  expect(t.paths()).toEqual(["a"]);
  await t.load("b");
  expect(t.names.of("p").get().error).toBeUndefined();
});

test("a new explorer.exclude empties the list and drops the running stream", async () => {
  const t = setup();
  await t.load("a");
  t.change({ reload: true });
  const done = t.names.ensure("p");
  t.exclude.set(["dist"]);
  expect(t.names.of("p").get()).toEqual({ entries: [], at: 0, loading: false });
  expect(t.runs[1]!.signal.aborted).toBe(true);
  t.runs[1]!.line("late");
  t.runs[1]!.end();
  await done;
  expect(t.paths()).toEqual([]);
  await t.load("c");
  expect(t.runs[2]!.input.exclude).toEqual(["dist"]);
});

test("dispose aborts the running stream", async () => {
  const t = setup();
  const done = t.names.ensure("p");
  t.names.dispose();
  expect(t.runs[0]!.signal.aborted).toBe(true);
  t.runs[0]!.end();
  await done;
  await t.names.ensure("p");
  expect(t.runs).toHaveLength(1);
});
