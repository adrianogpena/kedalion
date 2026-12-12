import { expect, test } from "bun:test";
import { nextWaiting, rangeIds, reselect, startedCandidates, stepRow, stepStarted, toggleCheck, toggleId, trackPrevious, waitingCandidates } from "../../src/sidebar/navigation";
import { sess } from "./fixtures";

test("rangeIds: inclusive in both directions, single when the anchor is missing", () => {
  const order = ["a", "b", "c", "d"];
  expect(rangeIds(order, "b", "d")).toEqual(["b", "c", "d"]);
  expect(rangeIds(order, "d", "b")).toEqual(["b", "c", "d"]);
  expect(rangeIds(order, undefined, "c")).toEqual(["c"]);
  expect(rangeIds(order, "x", "c")).toEqual(["c"]);
  expect(rangeIds(order, "a", "zz")).toEqual([]);
});

test("toggleId and toggleCheck", () => {
  expect(toggleId(["a"], "b")).toEqual(["a", "b"]);
  expect(toggleId(["a", "b"], "a")).toEqual(["b"]);
  expect(toggleCheck(["a"], "a")).toEqual(["a"]);
  expect(toggleCheck(["a", "b"], "a")).toEqual(["b"]);
  expect(toggleCheck([], "a")).toEqual(["a"]);
});

test("stepRow stops at the ends", () => {
  const o = ["a", "b", "c"];
  expect(stepRow(o, "a", -1)).toBe("a");
  expect(stepRow(o, "c", 1)).toBe("c");
  expect(stepRow(o, "a", 1)).toBe("b");
  expect(stepRow(o, undefined, 1)).toBe("a");
});

test("reselect: the key stays, else the next survivor, else the previous, else the first session", () => {
  const old = ["f:1", "s:a", "s:b", "s:c"];
  expect(reselect(old, "s:b", new Set(["s:b"]), ["f:1", "s:b"])).toBe("s:b");
  expect(reselect(old, "s:b", new Set(), ["f:1", "s:a", "s:c"])).toBe("s:c");
  expect(reselect(old, "s:c", new Set(), ["f:1", "s:a"])).toBe("s:a");
  expect(reselect(old, "s:z", new Set(), ["f:1", "s:q"])).toBe("s:q");
  expect(reselect(old, "s:z", new Set(), ["f:1"])).toBe("f:1");
});

test("trackPrevious keeps the last session and ignores non-session selections", () => {
  let s = trackPrevious({}, "a");
  s = trackPrevious(s, "b");
  expect(s).toEqual({ current: "b", previous: "a" });
  expect(trackPrevious(s, undefined)).toBe(s);
  expect(trackPrevious(s, "b")).toBe(s);
});

test("[ and ] step over non-stopped sessions, wrapping", () => {
  const list = [sess("a", { status: "stopped" }), sess("b", { status: "running" }), sess("c", { status: "idle" }), sess("d", { status: "stopped" })];
  const byId = new Map(list.map((s) => [s.id, s]));
  const cands = startedCandidates(["a", "b", "c", "d"], byId);
  expect(cands).toEqual(["b", "c"]);
  expect(stepStarted(cands, "b", 1)).toBe("c");
  expect(stepStarted(cands, "c", 1)).toBe("b");
  expect(stepStarted(cands, "b", -1)).toBe("c");
  expect(stepStarted(cands, "a", 1)).toBe("b");
  expect(stepStarted(cands, "a", -1)).toBe("c");
  expect(stepStarted([], "a", 1)).toBeUndefined();
});

test("next waiting: needs-you, then error and exited, then unseen done, oldest first; wraps", () => {
  const list = [
    sess("d1", { status: "done", statusSince: 10 }),
    sess("e1", { status: "error", statusSince: 30 }),
    sess("n2", { status: "needs-you", statusSince: 50 }),
    sess("n1", { status: "needs-you", statusSince: 20 }),
    sess("x1", { status: "exited", statusSince: 5 }),
    sess("i", { status: "idle" }),
  ];
  const c = waitingCandidates(list);
  expect(c).toEqual(["n1", "n2", "x1", "e1", "d1"]);
  expect(nextWaiting(c, undefined)).toBe("n1");
  expect(nextWaiting(c, "n1")).toBe("n2");
  expect(nextWaiting(c, "d1")).toBe("n1");
  expect(nextWaiting(c, "i")).toBe("n1");
  expect(nextWaiting([], "i")).toBeUndefined();
});
