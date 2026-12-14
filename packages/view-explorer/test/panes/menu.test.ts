import { describe, expect, test } from "bun:test";
import type { MenuItem } from "../../src/actions/menu";
import { addTab, newTab, setDirty, setPreview, singlePane, splitPane } from "../../src/model/layout";
import { minPx } from "../../src/panes/frame";
import { type TabCommands, tabMenu } from "../../src/panes/menu";
import type { Layout, Route } from "../../src/types";

const file = (path: string, project = "p") => newTab<Route>({ kind: "file", project, path });

function setup(layout: Layout<Route>, tabId: string) {
  const calls: unknown[][] = [];
  const cmd = new Proxy({}, { get: (_, name) => (...args: unknown[]) => void calls.push([name, ...args]) }) as TabCommands;
  const items = tabMenu(layout, tabId, (p) => p === "p", cmd).filter((e): e is MenuItem => e !== "sep");
  return { calls, labels: items.map((i) => i.label), item: (label: string) => items.find((i) => i.label === label)! };
}

describe("tabMenu", () => {
  const a = file("a.html");
  const b = file("b.ts");
  const two = addTab(singlePane(a), b);

  test("the items of the spec for a file", () => {
    expect(setup(two, a.id).labels).toEqual([
      "Close", "Close others", "Close to the right", "Close saved", "Close all",
      "Split right", "Split down", "Move left", "Move right",
      "Reveal in tree", "Open in Kedalion browser", "Copy full path", "Copy relative path",
    ]);
    expect(setup(two, b.id).labels).not.toContain("Open in Kedalion browser");
  });

  test("items without an effect are disabled", () => {
    const last = setup(two, b.id);
    expect(last.item("Close to the right").disabled).toBe(true);
    expect(last.item("Move right").disabled).toBe(true);
    expect(last.item("Move left").disabled).toBe(false);
    expect(setup(singlePane(a), a.id).item("Close others").disabled).toBe(true);
    expect(setup(setDirty(singlePane(a), a.id, true), a.id).item("Close saved").disabled).toBe(true);
    const other = file("t.txt", "kedalion-tickets");
    expect(setup(singlePane(other), other.id).item("Reveal in tree").disabled).toBe(true);
    const blank = newTab<Route>({ kind: "untitled", lang: "text" });
    expect(setup(singlePane(blank), blank.id).item("Copy full path").disabled).toBe(true);
  });

  test("a preview tab can be kept, and a tab moves to the next pane", () => {
    const preview = setup(setPreview(two, a.id, true), a.id);
    preview.item("Keep open").run();
    expect(preview.calls).toEqual([["pin", a.id]]);
    const split = splitPane(two, a.id, "right");
    const moved = setup(split, a.id);
    moved.item("Move to next pane").run();
    expect(moved.calls).toEqual([["move", a.id, split.panes[1]!.id]]);
  });
});

test("minPx adds up along the split and takes the largest across it", () => {
  const row = { dir: "row" as const, children: [{ pane: "a" }, { pane: "b" }], sizes: [0.5, 0.5] };
  const column = { dir: "column" as const, children: [{ pane: "c" }, row], sizes: [0.5, 0.5] };
  expect(minPx(column, "row")).toBe(320);
  expect(minPx(column, "column")).toBe(320);
  expect(minPx({ dir: "row", children: [column, { pane: "d" }], sizes: [0.5, 0.5] }, "row")).toBe(480);
});
