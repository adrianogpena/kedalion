import { describe, expect, test } from "bun:test";
import { newTab } from "../../src/model/layout";
import { tabLabels } from "../../src/panes/titles";
import type { Route } from "../../src/types";

const NAMES: Record<string, string> = { a: "App", b: "Base" };
const labels = (...routes: Route[]) => {
  const tabs = routes.map((r) => newTab(r));
  const out = tabLabels(tabs, (id) => NAMES[id] ?? "");
  return tabs.map((t) => out.get(t.id)!);
};
const file = (project: string, path: string): Route => ({ kind: "file", project, path });

describe("tabLabels", () => {
  test("a file shows its name, with the project and path as the tooltip", () => {
    expect(labels(file("a", "src/main.ts"))).toEqual([{ title: "main.ts", tip: "App/src/main.ts", icon: "file-code" }]);
  });

  test("files of one name show the shortest folder that tells them apart", () => {
    expect(labels(file("a", "ui/src/index.ts"), file("a", "server/src/index.ts"), file("a", "x.ts")).map((l) => l.title)).toEqual([
      "index.ts · ui/src",
      "index.ts · server/src",
      "x.ts",
    ]);
  });

  test("the same path in two projects shows the project", () => {
    expect(labels(file("a", "x.ts"), file("b", "x.ts")).map((l) => l.title)).toEqual(["x.ts · App", "x.ts · Base"]);
  });

  test("two tabs of one file keep the plain name", () => {
    expect(labels(file("a", "src/x.ts"), file("a", "src/x.ts")).map((l) => l.title)).toEqual(["x.ts", "x.ts"]);
  });

  test("the other kinds", () => {
    const all = labels(
      { kind: "welcome" },
      { kind: "untitled", lang: "text" },
      { kind: "untitled", lang: "sql", target: "C:\\tmp\\q.sql", saved: true },
      { kind: "terminal", project: "a", path: "" },
      { kind: "terminal", project: "a", path: "src/lib" },
      { kind: "diff", left: { project: "a", path: "x/l.ts" }, right: { project: "b", path: "r.ts" } },
      { kind: "changes", project: "a", path: "src/x.ts" },
    );
    expect(all.map((l) => l.title)).toEqual(["Welcome", "Untitled", "q.sql", "Terminal · App", "Terminal · lib", "l.ts ↔ r.ts", "x.ts (diff)"]);
    expect(all[2]!.tip).toBe("C:\\tmp\\q.sql");
    expect(all[5]!.tip).toBe("App/x/l.ts ↔ Base/r.ts");
  });
});
