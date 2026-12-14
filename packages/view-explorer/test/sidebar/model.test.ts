import { describe, expect, test } from "bun:test";
import type { Project } from "@kedalion/contract/explorer";
import { pickTree, secondTree, shownTrees, treesWithout } from "../../src/sidebar/model";

const list: Project[] = ["a", "b", "c"].map((id, position) => ({ id, path: `C:/${id}`, name: id, position }));

describe("sidebar model", () => {
  test("shows the stored projects that still exist", () => {
    expect(shownTrees({ trees: ["b", "a"], expanded: {} }, list)).toEqual(["b", "a"]);
    expect(shownTrees({ trees: ["x", "c"], expanded: {} }, list)).toEqual(["c"]);
    expect(shownTrees({ trees: ["b", "b"], expanded: {} }, list)).toEqual(["b"]);
  });

  test("falls back to an expanded project, then to the first", () => {
    expect(shownTrees({ trees: [], expanded: { b: ["b:"] } }, list)).toEqual(["b"]);
    expect(shownTrees({ trees: [], expanded: {} }, list)).toEqual(["a"]);
    expect(shownTrees({ trees: ["a"], expanded: {} }, [])).toEqual([]);
  });

  test("picks a project for one slot and swaps a shown one", () => {
    expect(pickTree(["a"], 0, "c")).toEqual(["c"]);
    expect(pickTree(["a", "b"], 1, "c")).toEqual(["a", "c"]);
    expect(pickTree(["a", "b"], 0, "b")).toEqual(["b", "a"]);
    expect(pickTree([], 0, "a")).toEqual(["a"]);
  });

  test("offers the next project for the second tree", () => {
    expect(secondTree(["c"], list)).toBe("a");
    expect(secondTree(["a", "b"], list)).toBeUndefined();
    expect(secondTree(["a"], list.slice(0, 1))).toBeUndefined();
  });

  test("the neighbour takes the place of a removed project", () => {
    expect(treesWithout(["b"], list, "b")).toEqual(["c"]);
    expect(treesWithout(["c"], list, "c")).toEqual(["b"]);
    expect(treesWithout(["a", "b"], list, "a")).toEqual(["b"]);
    expect(treesWithout(["b"], list, "a")).toEqual(["b"]);
    expect(treesWithout(["a"], list.slice(0, 1), "a")).toEqual([]);
  });
});
