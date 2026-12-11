import { describe, expect, test } from "bun:test";
import { useDom } from "../../ui/test/dom";
import { alignWhitespace, chunkAt, createDiff, lineStats, stepChunk } from "../src/diff";

useDom();

const host = () => {
  const el = document.createElement("div");
  document.body.append(el);
  return el;
};

const chunks = [
  { fromA: 0, toA: 1, fromB: 0, toB: 1 },
  { fromA: 10, toA: 12, fromB: 10, toB: 12 },
];

describe("diff lines", () => {
  test("step wraps around", () => {
    expect(stepChunk(chunks, 0, 100, 1)).toBe(1);
    expect(stepChunk(chunks, 11, 100, 1)).toBe(0);
    expect(stepChunk(chunks, 10, 100, -1)).toBe(0);
    expect(stepChunk(chunks, 0, 100, -1)).toBe(1);
    expect(stepChunk([], 0, 0, 1)).toBe(-1);
    expect(chunkAt(chunks, 10, 100)).toBe(1);
  });

  test("stats and whitespace alignment", () => {
    const doc = (text: string) => ({
      length: text.length,
      lineAt: (pos: number) => ({ number: text.slice(0, pos).split("\n").length }),
    });
    expect(lineStats(doc("a\nb"), doc("a\nb\nc"), [{ fromA: 3, toA: 3, fromB: 4, toB: 5 }])).toEqual({ added: 1, removed: 0 });
    expect(alignWhitespace("a  b\nc", "a b\nd")).toBe("a b\nc");
  });
});

describe("createDiff", () => {
  const before = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n";
  const after = "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\nextra\n";

  test("inline and split report stats", () => {
    const el = host();
    const seen: number[] = [];
    const diff = createDiff(el, { before, after, mode: "inline", onStats: (s) => seen.push(s.total) });
    expect(diff.stats().total).toBe(2);
    expect(diff.stats().added).toBe(2);
    expect(diff.stats().removed).toBe(1);
    expect(el.querySelector(".cm-mergeView")).toBeNull();
    diff.setMode("split");
    expect(el.querySelector(".cm-mergeView")).not.toBeNull();
    expect(diff.stats().total).toBe(2);
    expect(seen.length).toBeGreaterThan(0);
    diff.destroy();
    expect(el.querySelector(".cm-editor")).toBeNull();
  });

  test("next and prev wrap", () => {
    const el = host();
    const diff = createDiff(el, { before, after, mode: "split" });
    expect(diff.next()).toBe(true);
    const first = diff.stats().index;
    diff.next();
    expect(diff.stats().index).not.toBe(first);
    diff.next();
    expect(diff.stats().index).toBe(first);
    expect(diff.prev()).toBe(true);
    diff.destroy();
  });

  test("ignore whitespace drops whitespace-only changes", () => {
    const el = host();
    const diff = createDiff(el, { before: "a  b\nc", after: "a b\nc", mode: "inline" });
    expect(diff.stats().total).toBe(1);
    diff.setIgnoreWhitespace(true);
    expect(diff.stats().total).toBe(0);
    expect(diff.next()).toBe(false);
    diff.destroy();
  });

  test("unchanged parts collapse unless whole file", () => {
    const el = host();
    const diff = createDiff(el, { before, after, mode: "inline" });
    expect(el.querySelector(".cm-collapsedLines")).not.toBeNull();
    diff.setWholeFile(true);
    expect(el.querySelector(".cm-collapsedLines")).toBeNull();
    diff.destroy();
  });
});
