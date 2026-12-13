import { afterEach, expect, spyOn, test } from "bun:test";
import type { FileBatch } from "@kedalion/contract/explorer";
import { useDom } from "../../../ui/test/dom";
import { createChanges } from "../../src/state/changes";
import type { ChangeEvent, Changes } from "../../src/types";

useDom();

let made: Changes | undefined;

function setup() {
  let topic: ((data: unknown) => void) | undefined;
  let time = 1000;
  const events: ChangeEvent[] = [];
  const changes = createChanges({
    onTopic: (name, fn) => {
      expect(name).toBe("files.changes");
      topic = fn;
      return () => (topic = undefined);
    },
    now: () => time,
  });
  made = changes;
  changes.on((e) => events.push(e));
  return {
    changes,
    events,
    send: (b: FileBatch) => topic?.(b),
    pass: (ms: number) => (time += ms),
    subscribed: () => topic !== undefined,
  };
}

function visibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  made?.dispose();
  visibility("visible");
});

test("a batch becomes an event, overflow a reload", () => {
  const t = setup();
  t.send({ project: "p", changes: [{ path: "a", kind: "changed" }] });
  t.send({ project: "p", changes: [], overflow: true });
  expect(t.events).toEqual([
    { project: "p", changes: [{ path: "a", kind: "changed" }], reload: false },
    { project: "p", changes: [], reload: true },
  ]);
});

test("own paths are dropped for one second, a rename by either side", () => {
  const t = setup();
  t.changes.own("p", ["a", "old", "new2"]);
  t.send({
    project: "p",
    changes: [
      { path: "a", kind: "changed" },
      { path: "new", kind: "renamed", from: "old", to: "new" },
      { path: "new2", kind: "renamed", from: "old2", to: "new2" },
      { path: "b", kind: "created" },
    ],
  });
  t.send({ project: "q", changes: [{ path: "a", kind: "changed" }] });
  t.send({ project: "p", changes: [{ path: "a", kind: "changed" }] });
  expect(t.events.map((e) => [e.project, e.changes.map((c) => c.path)])).toEqual([
    ["p", ["b"]],
    ["q", ["a"]],
  ]);
  t.pass(1000);
  t.send({ project: "p", changes: [{ path: "a", kind: "changed" }] });
  expect(t.events).toHaveLength(3);
});

test("a hidden document gets one reload per touched project when shown", () => {
  const t = setup();
  visibility("hidden");
  t.send({ project: "p", changes: [{ path: "a", kind: "changed" }] });
  t.send({ project: "p", changes: [{ path: "b", kind: "created" }] });
  t.send({ project: "q", changes: [], overflow: true });
  expect(t.events).toEqual([]);
  visibility("visible");
  visibility("visible");
  expect(t.events).toEqual([
    { project: "p", changes: [], reload: true },
    { project: "q", changes: [], reload: true },
  ]);
});

test("a failing listener does not stop the others; dispose unsubscribes", () => {
  const t = setup();
  const log = spyOn(console, "error").mockImplementation(() => {});
  t.changes.dispose();
  expect(t.subscribed()).toBe(false);

  const u = setup();
  u.changes.on(() => {
    throw new Error("boom");
  });
  let later = 0;
  u.changes.on(() => later++);
  u.send({ project: "p", changes: [{ path: "a", kind: "changed" }] });
  expect(later).toBe(1);
  expect(u.events).toHaveLength(1);
  expect(log).toHaveBeenCalledTimes(1);
  log.mockRestore();
});
