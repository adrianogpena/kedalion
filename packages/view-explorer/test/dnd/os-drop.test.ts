import { expect, test } from "bun:test";
import { entriesOf, freeName, walkEntry } from "../../src/dnd/os-drop";
import { osDir, osFile } from "./fakes";

test("freeName numbers a taken name like the server copy route", () => {
  expect(freeName("a.txt", false, new Set())).toBe("a.txt");
  expect(freeName("a.txt", false, new Set(["a.txt"]))).toBe("a copy.txt");
  expect(freeName("a.txt", false, new Set(["a.txt", "a copy.txt"]))).toBe("a copy 2.txt");
  expect(freeName("dir.v2", true, new Set(["dir.v2"]))).toBe("dir.v2 copy");
  expect(freeName(".env", false, new Set([".env"]))).toBe(".env copy");
  expect(freeName("A.txt", false, new Set(["a.txt"]), (n) => n.toLowerCase())).toBe("A copy.txt");
});

test("walkEntry reads every batch and keeps the empty folders", async () => {
  const tree = await walkEntry(osDir("d", [osFile("1"), osFile("2"), osFile("3"), osDir("sub", [osFile("4")]), osDir("none", [])]));
  expect(tree.files.map((f) => f.rel.join("/"))).toEqual(["d/1", "d/2", "d/3", "d/sub/4"]);
  expect(tree.emptyDirs).toEqual([["d", "none"]]);
});

test("entriesOf skips text and items without an entry", () => {
  const a = osFile("a");
  const items = [
    { kind: "string", webkitGetAsEntry: () => null },
    { kind: "file", webkitGetAsEntry: () => null },
    { kind: "file", webkitGetAsEntry: () => a },
  ];
  expect(entriesOf({ items } as unknown as DataTransfer)).toEqual([a]);
});
