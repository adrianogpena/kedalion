import { describe, expect, test } from "bun:test";
import { searchLines, stepIndex } from "../src/find";
import { createRunState, isOpenableLink, parseOsc133 } from "../src/osc";

describe("parseOsc133", () => {
  test("marks and exit code", () => {
    expect(parseOsc133("A")).toEqual({ kind: "A" });
    expect(parseOsc133("B")).toEqual({ kind: "B" });
    expect(parseOsc133("C")).toEqual({ kind: "C" });
    expect(parseOsc133("D;0")).toEqual({ kind: "D", code: 0 });
    expect(parseOsc133("D;130")).toEqual({ kind: "D", code: 130 });
    expect(parseOsc133("D")).toEqual({ kind: "D", code: null });
    expect(parseOsc133("D;x")).toEqual({ kind: "D", code: null });
    expect(parseOsc133("Z")).toBeNull();
    expect(parseOsc133("")).toBeNull();
  });
});

describe("run state", () => {
  test("C starts, D ends with the code, A after C ends without one", () => {
    const log: string[] = [];
    const s = createRunState((r, c) => log.push(`${r}:${c}`));
    s.feed({ kind: "A" });
    s.feed({ kind: "C" });
    expect(s.running()).toBe(true);
    s.feed({ kind: "C" });
    s.feed({ kind: "D", code: 2 });
    s.feed({ kind: "D", code: 0 });
    s.feed({ kind: "C" });
    s.feed({ kind: "A" });
    expect(log).toEqual(["true:undefined", "false:2", "true:undefined", "false:undefined"]);
  });
});

describe("links", () => {
  test("http and https only", () => {
    expect(isOpenableLink("https://a.b")).toBe(true);
    expect(isOpenableLink("HTTP://a.b")).toBe(true);
    expect(isOpenableLink("file:///etc/passwd")).toBe(false);
    expect(isOpenableLink("javascript:alert(1)")).toBe(false);
    expect(isOpenableLink("ssh://h")).toBe(false);
  });
});

describe("searchLines", () => {
  const lines = ["Hello world", "hello again", "nothing"];
  test("plain, case-insensitive by default", () => {
    expect(searchLines(lines, "hello")).toEqual([
      { row: 0, col: 0, len: 5 },
      { row: 1, col: 0, len: 5 },
    ]);
    expect(searchLines(lines, "hello", { caseSensitive: true })).toEqual([{ row: 1, col: 0, len: 5 }]);
  });
  test("regex through re2js", () => {
    expect(searchLines(lines, "w\\w+|ag\\w+", { regex: true })).toEqual([
      { row: 0, col: 6, len: 5 },
      { row: 1, col: 6, len: 5 },
    ]);
    expect(searchLines(lines, "HELLO", { regex: true, caseSensitive: true })).toEqual([]);
  });
  test("a bad or unsupported pattern gives no matches", () => {
    expect(searchLines(lines, "(", { regex: true })).toEqual([]);
    expect(searchLines(lines, "(a)\\1", { regex: true })).toEqual([]);
  });
  test("a catastrophic pattern returns promptly", () => {
    const start = Date.now();
    searchLines(["a".repeat(40) + "b"], "(a+)+$", { regex: true });
    expect(Date.now() - start).toBeLessThan(1000);
  });
  test("empty query", () => {
    expect(searchLines(lines, "")).toEqual([]);
  });
  test("stepIndex wraps", () => {
    expect(stepIndex(-1, 3, 1)).toBe(0);
    expect(stepIndex(-1, 3, -1)).toBe(2);
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(0, 0, 1)).toBe(-1);
  });
});
