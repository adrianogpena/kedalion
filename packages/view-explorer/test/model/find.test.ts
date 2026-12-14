import type { SearchHit } from "@kedalion/contract/explorer";
import { describe, expect, test } from "bun:test";
import { findInTree, MAX_FORCED_OPEN } from "../../src/model/find";

const names: SearchHit[] = [
  { path: "readme-tab.md", kind: "file" },
  { path: "src", kind: "dir" },
  { path: "src/tabs.ts", kind: "file" },
  { path: "src/deep", kind: "dir" },
  { path: "src/deep/tab-bar.tsx", kind: "file" },
];

describe("findInTree", () => {
  test("an empty query finds nothing", () => {
    expect(findInTree("  ", names)).toBeUndefined();
  });

  test("matches in tree order, with counts and open folders", () => {
    const r = findInTree("TAB", names)!;
    expect(r.order).toEqual(["src/deep/tab-bar.tsx", "src/tabs.ts", "readme-tab.md"]);
    expect(r.matches.get("src/tabs.ts")).toEqual([0, 1, 2]);
    expect(r.counts.get("src")).toBe(2);
    expect(r.counts.get("")).toBe(3);
    expect([...r.open]).toEqual(["", "src", "src/deep"]);
  });

  test("a query with a slash or backslash matches the path", () => {
    const r = findInTree("deep\\tab", names)!;
    expect(r.order).toEqual(["src/deep/tab-bar.tsx"]);
    expect(r.matches.get("src/deep/tab-bar.tsx")).toEqual([0, 1, 2]);
  });

  test("forced open folders are capped", () => {
    const many = Array.from({ length: 500 }, (_, i): SearchHit => ({ path: `d${i}/hit`, kind: "file" }));
    expect(findInTree("hit", many)!.open.size).toBe(MAX_FORCED_OPEN);
  });
});
