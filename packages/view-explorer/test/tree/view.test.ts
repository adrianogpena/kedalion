import { afterEach, describe, expect, test } from "bun:test";
import type { FsEntry, GitStatus, SearchHit } from "@kedalion/contract/explorer";
import { useDom } from "../../../ui/test/dom";
import { signal } from "../../../ui/src/core/signal";
import { createUiState } from "../../src/state/ui";
import { mountTree, type Tree, type TreeActions } from "../../src/tree/view";
import type { ChangeEvent, ExplorerState, NameList, Route } from "../../src/types";

useDom();

const file = (name: string, extra: Partial<FsEntry> = {}): FsEntry => ({ name, kind: "file", size: 1, mtime: 1, ...extra });
const dir = (name: string, extra: Partial<FsEntry> = {}): FsEntry => ({ name, kind: "dir", size: 0, mtime: 1, ...extra });

const DISK: Record<string, FsEntry[]> = {
  "": [dir("src"), dir("node_modules"), file("a.ts"), file("b.txt")],
  src: [file("m.ts")],
};

const CHAIN = { "": [dir("src")], src: [dir("deep")], "src/deep": [file("x.ts")] };

let tree: Tree | undefined;
afterEach(() => {
  tree?.destroy();
  tree = undefined;
  document.body.replaceChildren();
});

async function setup(opts: { disk?: Record<string, FsEntry[]>; settings?: Record<string, unknown>; status?: Partial<GitStatus>; names?: SearchHit[]; route?: Route; actions?: TreeActions } = {}) {
  const disk = opts.disk ?? { ...DISK };
  const calls: [string, any][] = [];
  const opened: unknown[] = [];
  const notices: string[] = [];
  const stored = new Map<string, unknown>();
  let onChange: ((e: ChangeEvent) => void) | undefined;
  const names = signal<NameList>({ entries: opts.names ?? [], at: 1, loading: false });
  const project = { id: "p1", path: "C:/p", name: "Proj", position: 0 };
  const state = {
    deps: {
      call: async (name: string, input: any) => {
        calls.push([name, input]);
        if (name === "files.list") {
          if (!disk[input.path]) throw new Error("gone");
          return { entries: disk[input.path] };
        }
        if (name === "git.status") return { branch: "main", ahead: 0, behind: 0, files: [], ...opts.status };
        throw new Error(name);
      },
      setting: (key: string) => opts.settings?.[key],
      notify: { notice: (t: string) => void notices.push(t), errorBar: () => {} },
    },
    ui: createUiState({ load: async (k) => stored.get(k), save: (k, v) => void stored.set(k, v), flush: async () => {} }),
    projects: { list: signal([project]), loaded: signal(true), get: () => project },
    changes: { on: (fn: (e: ChangeEvent) => void) => ((onChange = fn), () => {}) },
    names: { of: () => names, ensure: async () => {} },
    workspace: {
      activeRoute: () => opts.route,
      openFile: (ref: unknown, o: unknown) => (opened.push([ref, o]), "t"),
      open: (route: unknown) => (opened.push(route), "t"),
    },
  } as unknown as ExplorerState;
  const host = document.createElement("div");
  document.body.append(host);
  tree = mountTree(host, state, "p1", opts.actions);
  await tree.settled();

  const rows = () => [...host.querySelectorAll<HTMLElement>(".nc-tree-row")];
  const row = (path: string) => rows().find((r) => r.dataset.path === path)!;
  const settle = async () => {
    await tree!.settled();
    await new Promise((r) => setTimeout(r, 0));
  };
  const click = async (path: string, init: MouseEventInit = {}) => {
    row(path).dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
    await settle();
  };
  const key = async (name: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
    document.activeElement!.dispatchEvent(event);
    await settle();
    return event;
  };
  const paths = () => rows().map((r) => r.dataset.path);
  const change = async (e: ChangeEvent) => {
    onChange!(e);
    await settle();
  };
  return { host, state, calls, opened, notices, disk, rows, row, click, key, paths, settle, change };
}

describe("tree view", () => {
  test("lists the root with the project name and branch, and folders on first expand", async () => {
    const t = await setup();
    expect(t.paths()).toEqual(["", "src", "node_modules", "a.ts", "b.txt"]);
    expect(t.row("").textContent).toContain("Proj");
    expect(t.row("").textContent).toContain("main");
    expect(t.row("node_modules").dataset.dim).toBe("");
    expect(t.calls.filter(([n]) => n === "files.list").map(([, i]) => i.path)).toEqual([""]);
    await t.click("src");
    expect(t.paths()).toContain("src/m.ts");
    expect(t.state.ui.state.get().expanded.p1).toEqual(["p1:", "p1:src"]);
  });

  test("joins a chain of single folders into one row with segments", async () => {
    const t = await setup({ disk: CHAIN });
    await t.click("src");
    await t.click("src/deep");
    const chain = t.row("src/deep");
    expect([...chain.querySelectorAll(".nc-tree-seg")].map((s) => s.textContent)).toEqual(["src", "deep"]);
    expect(t.paths()).toContain("src/deep/x.ts");
  });

  test("marks changed files, folders and ignored paths", async () => {
    const t = await setup({
      status: {
        files: [
          { path: "a.ts", index: ".", worktree: "M", group: "unstaged" },
          { path: "src/deep/x.ts", index: "D", worktree: ".", group: "staged" },
        ] as GitStatus["files"],
        ignored: ["node_modules/"],
      },
    });
    expect(t.row("a.ts").dataset.git).toBe("warn");
    expect(t.row("a.ts").querySelector(".nc-tree-mark")!.textContent).toBe("M");
    expect(t.row("src").dataset.git).toBeUndefined();
    expect(t.row("src").querySelector<HTMLElement>(".nc-tree-mark")!.dataset.tone).toBe("crit");
    expect(t.row("node_modules").dataset.ignored).toBe("");
  });

  test("moves and opens with the keys, and leaves other shortcuts alone", async () => {
    const t = await setup();
    tree!.focus();
    await t.key("End");
    expect(tree!.focused()!.path).toBe("b.txt");
    await t.key("Home");
    expect(tree!.focused()!.kind).toBe("root");
    await t.key("ArrowDown");
    await t.key("ArrowRight");
    expect(t.row("src").getAttribute("aria-expanded")).toBe("true");
    await t.key("ArrowLeft");
    expect(t.row("src").getAttribute("aria-expanded")).toBe("false");
    await t.key("ArrowLeft");
    expect(tree!.focused()!.kind).toBe("root");
    await t.key("End");
    await t.key("Enter");
    expect(t.opened.at(-1)).toEqual([{ project: "p1", path: "b.txt" }, { preview: false }]);
    await t.key("Enter", { ctrlKey: true });
    expect(t.opened.at(-1)).toEqual([{ project: "p1", path: "b.txt" }, { side: true }]);
    for (const name of ["j", "d", "s"]) expect((await t.key(name, { ctrlKey: true })).defaultPrevented).toBe(false);
  });

  test("asks for rename and delete, and refuses a multi delete", async () => {
    const asked: string[] = [];
    const t = await setup({ actions: { rename: (n) => asked.push(`rename ${n.path}`), delete: (n) => asked.push(`delete ${n.path}`) } });
    await t.click("a.ts");
    await t.key("F2");
    await t.key("Delete");
    expect(asked).toEqual(["rename a.ts", "delete a.ts"]);
    await t.click("b.txt", { ctrlKey: true });
    await t.key("Delete");
    expect(t.notices).toEqual(["Delete one item at a time"]);
  });

  test("opens a preview on a click, and the changes while a diff tab is active", async () => {
    const t = await setup();
    await t.click("a.ts");
    expect(t.opened.at(-1)).toEqual([{ project: "p1", path: "a.ts" }, { preview: true }]);
    tree!.destroy();
    document.body.replaceChildren();
    const d = await setup({
      route: { kind: "changes", project: "p1", path: "b.txt" },
      status: { files: [{ path: "a.ts", index: ".", worktree: "M", group: "unstaged" }] as GitStatus["files"] },
    });
    await d.click("a.ts");
    expect(d.opened).toEqual([{ kind: "changes", project: "p1", path: "a.ts" }]);
  });

  test("filters to the matches and their folders without listing them", async () => {
    const t = await setup({ names: [{ path: "src/deep/x.ts", kind: "file" }, { path: "a.ts", kind: "file" }] });
    await tree!.setFind("x.t", true);
    await t.settle();
    expect(t.paths()).toEqual(["", "src", "src/deep", "src/deep/x.ts"]);
    expect(t.row("src/deep/x.ts").querySelector("mark")!.textContent).toBe("x.t");
    expect(tree!.find.get()).toEqual({ index: 0, total: 1, capped: false });
    await tree!.setFind("", true);
    expect(t.paths()).toContain("b.txt");
  });

  test("reloads a changed folder and keeps the rows of one that fails", async () => {
    const t = await setup();
    t.disk[""] = [file("new.ts")];
    await t.change({ project: "p1", changes: [{ kind: "created", path: "new.ts" }] as ChangeEvent["changes"], reload: false });
    expect(t.paths()).toEqual(["", "new.ts"]);
    delete t.disk[""];
    await t.change({ project: "p1", changes: [], reload: true });
    expect(t.paths()).toEqual(["", "new.ts"]);
  });

  test("draws only a window of 20,000 rows", async () => {
    const t = await setup({ disk: { "": Array.from({ length: 20_000 }, (_, i) => file(`f${i}.ts`)) } });
    expect(t.rows().length).toBeLessThan(80);
    tree!.focus();
    await t.key("End");
    expect(tree!.focused()!.path).toBe("f19999.ts");
    expect(t.rows().length).toBeLessThan(80);
  });

  test("shows an inline input and keeps it with the error", async () => {
    const t = await setup();
    tree!.edit({ under: "", value: "", label: "New file name", submit: async () => "This name is not valid." });
    const input = t.host.querySelector<HTMLInputElement>(".nc-tree-new input")!;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await t.settle();
    expect(t.host.querySelector(".ex-err")!.textContent).toBe("This name is not valid.");
  });
});
