import { describe, expect, test } from "bun:test";
import { parseLayout, storedLayout } from "../../src/state/persist";
import type { Layout, Route } from "../../src/types";

const known = new Set(["p1"]);
const file = (path: string, project = "p1"): Route => ({ kind: "file", project, path });
const tab = (id: string, route: unknown) => ({ id, route });
const pane = (id: string, ...tabs: unknown[]) => ({ id, active: "?", tabs });

describe("storedLayout", () => {
  test("drops history, the dirty flag and untitled text", () => {
    const layout: Layout<Route> = {
      focused: "a",
      panes: [
        {
          id: "a",
          active: "t1",
          tabs: [{ id: "t1", route: { kind: "untitled", lang: "sql", text: "select 1", target: "C:/x.sql" }, back: [file("a")], forward: [], dirty: true, preview: true }],
        },
      ],
    };
    expect(storedLayout(layout)).toEqual({
      focused: "a",
      panes: [{ id: "a", active: "t1", tabs: [{ id: "t1", route: { kind: "untitled", lang: "sql", target: "C:/x.sql" }, preview: true }] }],
    });
  });
});

describe("parseLayout", () => {
  test("drops broken routes, unknown projects and empty panes, and repairs focus and active", () => {
    const layout = parseLayout(
      {
        focused: "gone",
        panes: [
          pane("a", tab("t1", { kind: "file", project: "p1", path: 3 }), tab("t2", file("a.txt")), tab("t3", file("b", "nope"))),
          pane("b", tab("t4", { kind: "diff", left: { project: "p1", path: "a" }, right: { project: "nope", path: "b" } })),
          pane("c", tab("t5", file("note.md", "kedalion-tickets"))),
        ],
      },
      known,
    )!;
    expect(layout.focused).toBe("a");
    expect(layout.panes.map((p) => [p.id, p.active, p.tabs.map((t) => t.id)])).toEqual([
      ["a", "t2", ["t2"]],
      ["c", "t5", ["t5"]],
    ]);
  });

  test("keeps at most four panes", () => {
    const panes = ["a", "b", "c", "d", "e"].map((id) => pane(id, tab(`t${id}`, { kind: "welcome" })));
    expect(parseLayout({ panes }, known)!.panes.map((p) => p.id)).toEqual(["a", "b", "c", "d"]);
  });

  test("keeps the tree only when it names every pane once", () => {
    const panes = [pane("a", tab("t1", file("a"))), pane("b", tab("t2", file("b")))];
    const tree = (...ids: string[]) => ({ dir: "column", children: ids.map((id) => ({ pane: id })), sizes: ids.map(() => 1 / ids.length) });
    expect(parseLayout({ panes, tree: tree("a", "b") }, known)!.tree).toEqual(tree("a", "b") as never);
    expect(parseLayout({ panes, tree: tree("a", "a") }, known)!.tree).toBeUndefined();
    expect(parseLayout({ panes, tree: tree("a", "b", "c") }, known)!.tree).toBeUndefined();
  });

  test("is null when nothing is left", () => {
    expect(parseLayout(null, known)).toBeNull();
    expect(parseLayout({ panes: [pane("a", tab("t1", { kind: "other" }))] }, known)).toBeNull();
  });
});
