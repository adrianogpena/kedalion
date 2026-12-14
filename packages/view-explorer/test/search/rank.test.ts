import { describe, expect, test } from "bun:test";
import { rankFiles, scorePath } from "../../src/search/rank";

const files = (...paths: string[]) => paths.map((path) => ({ project: "p", path }));
const paths = (found: { path: string }[]) => found.map((f) => f.path);

describe("quick open ranking", () => {
  test("ranks by the name before the path", () => {
    const found = rankFiles(files("tab/x.ts", "src/table.ts", "src/my-tab.ts", "src/tab", "src/stab.ts", "src/t_a_b.ts", "src/none.md"), "tab", [], 10);
    expect(paths(found)).toEqual(["src/tab", "src/table.ts", "src/my-tab.ts", "src/stab.ts", "tab/x.ts", "src/t_a_b.ts"]);
    expect(scorePath("src/none.md", "tab")).toBe(0);
  });

  test("puts recent files first, newest first", () => {
    const found = rankFiles(files("a.ts", "b.ts", "c.ts"), "ts", ["p:c.ts", "p:b.ts"], 10);
    expect(paths(found)).toEqual(["c.ts", "b.ts", "a.ts"]);
  });

  test("keeps the given order without a query and cuts at the limit", () => {
    expect(paths(rankFiles(files("z/long.ts", "a.ts", "m.ts"), " ", ["p:m.ts"], 2))).toEqual(["m.ts", "z/long.ts"]);
  });

  test("takes a backslash as a slash", () => {
    expect(paths(rankFiles(files("src/a.ts", "a.ts"), "src\\a", [], 10))).toEqual(["src/a.ts"]);
  });
});
