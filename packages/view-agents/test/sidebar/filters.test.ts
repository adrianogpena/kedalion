import { expect, test } from "bun:test";
import {
  bucketCounts,
  bucketOf,
  filterSessions,
  fuzzyMatch,
  listedBuckets,
  nextTime,
  noFilters,
  parseQuery,
  timeCutoff,
  titleNote,
  toggleStatus,
} from "../../src/sidebar/filters";
import { sess } from "./fixtures";

const NOW = new Date(2026, 11, 12, 15, 30).getTime();
const HOUR = 3_600_000;

test("parseQuery: full text and one status key in either order", () => {
  expect(parseQuery("foo")).toEqual({ full: false, needle: "foo" });
  expect(parseQuery("?foo")).toEqual({ full: true, needle: "foo" });
  expect(parseQuery("?@foo")).toEqual({ full: true, status: "waiting", needle: "foo" });
  expect(parseQuery("@?foo")).toEqual({ full: true, status: "waiting", needle: "foo" });
  expect(parseQuery("!  bar ")).toEqual({ full: false, status: "running", needle: "bar" });
  expect(parseQuery("@#x")).toEqual({ full: false, status: "waiting", needle: "#x" });
  expect(parseQuery("")).toEqual({ full: false, needle: "" });
});

test("bucketOf: done is its own bucket, exited counts as error, starting as running", () => {
  expect(bucketOf({ status: "done" })).toBe("done");
  expect(bucketOf({ status: "needs-you" })).toBe("waiting");
  expect(bucketOf({ status: "exited" })).toBe("error");
  expect(bucketOf({ status: "starting" })).toBe("running");
});

test("fuzzyMatch: case-insensitive subsequence with indices", () => {
  expect(fuzzyMatch("Fix the Parser", "ftp")).toEqual([0, 4, 8]);
  expect(fuzzyMatch("abc", "acb")).toBeNull();
  expect(fuzzyMatch("abc", "")).toEqual([]);
});

test("timeCutoff: today is local midnight, 3d and 7d are rolling", () => {
  expect(timeCutoff("all", NOW)).toBeUndefined();
  expect(timeCutoff("today", NOW)).toBe(new Date(2026, 11, 12).getTime());
  expect(timeCutoff("3d", NOW)).toBe(NOW - 72 * HOUR);
  expect(timeCutoff("7d", NOW)).toBe(NOW - 168 * HOUR);
});

test("nextTime cycles all > today > 3d > 7d > all", () => {
  let f = noFilters();
  const seen = [];
  for (let i = 0; i < 4; i++) {
    f = nextTime(f);
    seen.push(f.time);
  }
  expect(seen).toEqual(["today", "3d", "7d", "all"]);
});

test("filterSessions: no filter and no text hides nothing", () => {
  const r = filterSessions({ sessions: [sess("a")], filters: noFilters(), query: "", now: NOW });
  expect(r.ids).toBeNull();
});

test("filterSessions: status is OR within the set, AND with time and text", () => {
  const sessions = [
    sess("a", { status: "running", updatedAt: NOW }),
    sess("b", { status: "needs-you", updatedAt: NOW - 100 * HOUR }),
    sess("c", { status: "idle", updatedAt: NOW }),
    sess("d", { status: "done", updatedAt: NOW, archived: true }),
  ];
  let f = toggleStatus(toggleStatus(noFilters(), "running"), "waiting");
  expect([...filterSessions({ sessions, filters: f, query: "", now: NOW }).ids!]).toEqual(["a", "b"]);
  f = { ...f, time: "3d" };
  expect([...filterSessions({ sessions, filters: f, query: "", now: NOW }).ids!]).toEqual(["a"]);
  expect([...filterSessions({ sessions, filters: f, query: "zzz", now: NOW }).ids!]).toEqual([]);
});

test("filterSessions: a status key in the query adds to the status filters", () => {
  const sessions = [sess("a", { status: "running" }), sess("b", { status: "idle" })];
  const r = filterSessions({ sessions, filters: noFilters(), query: "#", now: NOW });
  expect([...r.ids!]).toEqual(["b"]);
  expect(r.filters.status.has("idle")).toBe(true);
});

test("filterSessions: fuzzy search hides non-matching rows", () => {
  const sessions = [sess("a", { title: "Fix the parser" }), sess("b", { title: "Write docs" })];
  expect([...filterSessions({ sessions, filters: noFilters(), query: "fpar", now: NOW }).ids!]).toEqual(["a"]);
});

test("filterSessions: full text uses stream hits and returns snippets", () => {
  const sessions = [sess("a"), sess("b")];
  const hits = new Map([["b", "…found it…"]]);
  const r = filterSessions({ sessions, filters: noFilters(), query: "?found", now: NOW, hits });
  expect([...r.ids!]).toEqual(["b"]);
  expect(r.snippets.get("b")).toBe("…found it…");
  expect([...filterSessions({ sessions, filters: noFilters(), query: "?found", now: NOW }).ids!]).toEqual([]);
});

test("bucket counts list a bucket only while above 0 or on", () => {
  const sessions = [sess("a", { status: "running" }), sess("b", { status: "done" }), sess("c", { status: "stopped", archived: true })];
  const counts = bucketCounts(sessions);
  expect(counts).toEqual({ running: 1, waiting: 0, done: 1, idle: 0, error: 0, stopped: 0 });
  expect(listedBuckets(counts, noFilters())).toEqual(["running", "done"]);
  expect(listedBuckets(counts, toggleStatus(noFilters(), "error"))).toEqual(["running", "done", "error"]);
});

test("titleNote joins the active modes in spec order", () => {
  const l = { selected: (n: number) => `${n} selected`, filtered: "filtered", actionable: "actionable", activeOnTop: "active on top" };
  expect(titleNote({}, l)).toBe("");
  expect(titleNote({ activeOnTop: true, selected: 2, filtered: true }, l)).toBe("· 2 selected · filtered · active on top");
});
