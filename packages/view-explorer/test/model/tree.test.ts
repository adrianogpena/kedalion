import type { FsEntry } from "@kedalion/contract/explorer";
import { describe, expect, test } from "bun:test";
import { NESTING_DEFAULTS } from "../../src/model/nesting";
import { buildRows, firstChildId, isInside, nextId, parentId, prevId, rangeIds, type RowsInput } from "../../src/model/tree";

const entry = (name: string, kind: FsEntry["kind"] = "file", more: Partial<FsEntry> = {}): FsEntry => ({ name, kind, size: 0, mtime: 0, ...more });
const dir = (name: string, more?: Partial<FsEntry>) => entry(name, "dir", more);

const input = (folders: Record<string, FsEntry[]>, expanded: string[], more: Partial<RowsInput> = {}): RowsInput => ({
  project: "p",
  rootName: "proj",
  folders: new Map(Object.entries(folders)),
  expanded: new Set(expanded.map((path) => `p:${path}`)),
  compact: true,
  ...more,
});
const ids = (i: RowsInput) => buildRows(i).map((r) => r.id);

const chain = { "": [dir("a"), entry("z.txt")], a: [dir("b")], "a/b": [dir("c")], "a/b/c": [entry("f.ts")] };

describe("buildRows", () => {
  test("root row, then the children of open folders", () => {
    const rows = buildRows(input({ "": [dir("a"), entry("z.txt")] }, [""]));
    expect(rows.map((r) => [r.id, r.depth, r.kind])).toEqual([["p:", 0, "dir"], ["p:a", 1, "dir"], ["p:z.txt", 1, "file"]]);
    expect(rows[0]!.locked).toBe(true);
    expect(rows[2]!).toMatchObject({ posinset: 2, setsize: 2, locked: false, sealed: false });
  });

  test("an open folder that is not listed yet is loading", () => {
    expect(buildRows(input({}, [""]))[0]!.loading).toBe(true);
    expect(buildRows(input({ "": [dir("a")] }, ["", "a"]))[1]!).toMatchObject({ open: true, loading: true, hasChildren: true });
  });

  test("compact chains join single folder children, never from depth 0", () => {
    const rows = buildRows(input(chain, ["", "a", "a/b", "a/b/c"]));
    expect(rows[1]!.segments?.map((s) => s.name)).toEqual(["a", "b", "c"]);
    expect(rows[1]!.id).toBe("p:a/b/c");
    expect(rows[2]!).toMatchObject({ id: "p:a/b/c/f.ts", depth: 2 });
    expect(buildRows(input({ "": [dir("a")], a: [] }, [""]))[0]!.segments).toBeUndefined();
  });

  test("nested files follow their open parent", () => {
    const files = { "": [entry("a.js"), entry("a.ts"), entry("b.md")] };
    const closed = buildRows(input(files, [""], { nesting: NESTING_DEFAULTS }));
    expect(closed.map((r) => r.path)).toEqual(["", "a.ts", "b.md"]);
    expect(closed[1]!.hasChildren).toBe(true);
    const open = buildRows(input(files, ["", "a.ts"], { nesting: NESTING_DEFAULTS }));
    expect(open[2]!).toMatchObject({ path: "a.js", nested: true, depth: 2 });
  });

  test("external links are sealed, broken and read-only entries also locked", () => {
    const rows = buildRows(
      input({ "": [dir("ext", { external: true }), entry("gone", "link", { outside: true })], ext: [entry("x", "file", { readOnly: true })] }, ["", "ext"]),
    );
    expect(rows.map((r) => [r.path, r.sealed, r.locked])).toEqual([
      ["", false, true],
      ["ext", true, false],
      ["ext/x", true, true],
      ["gone", true, true],
    ]);
  });

  test("the find filter keeps the given ids and opens folders, nested holders included", () => {
    const only = { ids: new Set(["p:a", "p:a/x.js"]), open: new Set(["p:", "p:a"]) };
    expect(ids(input({ "": [dir("a"), entry("z")], a: [entry("x.ts"), entry("x.js"), entry("y")] }, [], { only, nesting: NESTING_DEFAULTS }))).toEqual([
      "p:",
      "p:a",
      "p:a/x.ts",
      "p:a/x.js",
    ]);
  });

  test("20,000 entries build in under 200 ms", () => {
    const folders: Record<string, FsEntry[]> = { "": Array.from({ length: 200 }, (_, i) => dir(`d${i}`)) };
    const expanded = [""];
    for (let i = 0; i < 200; i++) {
      folders[`d${i}`] = Array.from({ length: 100 }, (_, j) => entry(`f${j}.ts`));
      expanded.push(`d${i}`);
    }
    const start = performance.now();
    const rows = buildRows(input(folders, expanded, { nesting: NESTING_DEFAULTS }));
    expect(performance.now() - start).toBeLessThan(200);
    expect(rows.length).toBe(20201);
  });
});

describe("key helpers", () => {
  const rows = buildRows(input(chain, ["", "a", "a/b", "a/b/c"]));

  test("next, previous, parent and first child, through compact segments", () => {
    expect(nextId(rows, "p:")).toBe("p:a/b/c");
    expect(prevId(rows, "p:")).toBeUndefined();
    expect(parentId(rows, "p:a/b/c/f.ts")).toBe("p:a/b/c");
    expect(parentId(rows, "p:a/b/c")).toBe("p:a/b");
    expect(parentId(rows, "p:a")).toBe("p:");
    expect(firstChildId(rows, "p:a")).toBe("p:a/b");
    expect(firstChildId(rows, "p:a/b/c")).toBe("p:a/b/c/f.ts");
    expect(firstChildId(rows, "p:z.txt")).toBeUndefined();
  });

  test("range between two ids, either way", () => {
    expect(rangeIds(rows, "p:z.txt", "p:a/b")).toEqual(["p:a/b/c", "p:a/b/c/f.ts", "p:z.txt"]);
    expect(rangeIds(rows, "p:gone", "p:z.txt")).toEqual(["p:z.txt"]);
  });

  test("inside", () => {
    expect(isInside(rows, "p:a/b/c/f.ts", "p:a")).toBe(true);
    expect(isInside(rows, "p:a/b", "p:a/b/c")).toBe(false);
    expect(isInside(rows, "p:a/b/c", "p:a")).toBe(true);
    expect(isInside(rows, "p:z.txt", "p:a")).toBe(false);
  });
});
