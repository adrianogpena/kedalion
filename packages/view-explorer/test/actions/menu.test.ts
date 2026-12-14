import { describe, expect, test } from "bun:test";
import { OPENABLE_EXTENSIONS } from "../../../platform/src/open";
import { type MenuCommands, type MenuContext, type MenuItem, menuItems, OPENABLE } from "../../src/actions/menu";
import type { TreeNode } from "../../src/tree/view";

const node = (path: string, extra: Partial<TreeNode> = {}): TreeNode => ({ id: `p:${path}`, project: "p", path, kind: "file", sealed: false, locked: false, ...extra });
const root = node("", { kind: "root", locked: true });

function build(nodes: TreeNode[], extra: Partial<MenuContext> = {}) {
  const calls: [string, unknown[]][] = [];
  const cmd = new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => void calls.push([name, args]) }) as MenuCommands;
  const ctx: MenuContext = { os: "win", editors: [], canPaste: false, git: { repo: true }, ...extra };
  const items = menuItems(nodes, ctx, cmd).filter((i): i is MenuItem => i !== "sep");
  return {
    calls,
    labels: items.map((i) => i.label),
    item: (label: string) => items.find((i) => i.label === label)!,
    off: () => items.filter((i) => i.disabled).map((i) => i.label),
  };
}

describe("tree menu", () => {
  test("the openable types are those of the platform", () => {
    expect([...OPENABLE].map((e) => `.${e}`).sort()).toEqual([...OPENABLE_EXTENSIONS].sort());
  });

  test("the root has no rename, delete, copy or cut", () => {
    const m = build([root]);
    for (const label of ["Rename", "Delete", "Copy", "Cut", "Duplicate", "Copy relative path", "Open"]) expect(m.labels).not.toContain(label);
    for (const label of ["New file", "New folder", "Paste", "Open terminal here", "Copy full path"]) expect(m.labels).toContain(label);
  });

  test("a sealed node takes no create, paste, diff or OS action; a locked one no rename, delete or copy", () => {
    const m = build([node("a.txt", { sealed: true, locked: true })], {
      canPaste: true,
      editors: [{ id: "vscode", name: "VS Code", path: "C:/code.exe", custom: false }],
    });
    expect(m.off()).toEqual(
      expect.arrayContaining([
        "Show diff", "New file", "New folder", "Paste", "Copy", "Cut", "Rename", "Delete", "Reveal in File Explorer", "Open in VS Code", "Open with default app",
      ]),
    );
    expect(m.off()).not.toContain("Open");
    expect(m.off()).not.toContain("Copy full path");
  });

  test("Show diff is off for an unmarked file only while marks are on", () => {
    expect(build([node("a.ts")]).item("Show diff").disabled).toBe(false);
    expect(build([node("a.ts")], { git: { repo: true, marks: new Map() } }).item("Show diff").disabled).toBe(true);
    expect(build([node("a.ts")], { git: { repo: true, marks: new Map([["a.ts", {}]]) } }).item("Show diff").disabled).toBe(false);
    expect(build([node("a.ts")], { git: { repo: false } }).item("Show diff").disabled).toBe(true);
  });

  test("archives offer extract, by association too", () => {
    expect(build([node("a.tar.gz")]).labels).toContain("Extract here");
    expect(build([node("a.ts")]).labels).not.toContain("Extract here");
    expect(build([node("a.pack")], { associations: [{ pattern: "*.pack", as: "zip" }] }).labels).toContain("Extract to…");
  });

  test("a missing editor is hidden; browser and default app go by type", () => {
    const editors = [
      { id: "vscode", name: "VS Code", path: null, custom: false },
      { id: "intellij", name: "IntelliJ IDEA", path: "C:/idea.exe", custom: false },
    ] as const;
    const m = build([node("a.html")], { editors });
    expect(m.labels).not.toContain("Open in VS Code");
    m.item("Open in IntelliJ IDEA").run();
    expect(m.calls[0]![0]).toBe("openInEditor");
    expect(m.calls[0]![1][1]).toBe("intellij");
    expect(m.labels).toContain("Open in Kedalion browser");
    expect(m.item("Open with default app").disabled).toBe(true);
    expect(build([node("a.ts")]).labels).not.toContain("Open in Kedalion browser");
    expect(build([node("a.pdf")]).item("Open with default app").disabled).toBe(false);
  });

  test("compare with the selected file, not with itself", () => {
    expect(build([node("a.ts")]).item("Compare with selected").disabled).toBe(true);
    const compareWith = { project: "p", path: "src/a.ts" };
    expect(build([node("src/a.ts")], { compareWith }).item("Compare with selected (a.ts)").disabled).toBe(true);
    const m = build([node("b.ts")], { compareWith });
    m.item("Compare with selected (a.ts)").run();
    expect(m.calls[0]).toEqual(["compare", [compareWith, node("b.ts")]]);
  });

  test("several: compare needs two files, compress one folder, delete is off", () => {
    const pair = build([node("a.ts"), node("b.ts")]);
    expect(pair.off()).toEqual(["Delete"]);
    expect(build([node("a.ts"), node("src", { kind: "dir" })]).item("Compare selected").disabled).toBe(true);
    expect(build([node("a.ts"), node("src/b.ts")]).item("Compress to zip").disabled).toBe(true);
  });
});
