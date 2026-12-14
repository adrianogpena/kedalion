import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { RpcError } from "../../../ui/src/core/rpc";
import { useDom } from "../../../ui/test/dom";
import { loadSides } from "../../src/diff/load";
import type { TabView } from "../../src/panes";
import type { ExplorerState, Route, Tab } from "../../src/types";

useDom();

let mountDiffTab: typeof import("../../src/diff").mountDiffTab;
beforeAll(async () => {
  ({ mountDiffTab } = await import("../../src/diff"));
});

let view: TabView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 0));
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const before = "one\ntwo\nthree\nfour\n";
const after = "one\nTWO\nthree\nfour\nfive\n";
const read = (text: string) => ({ text: text.replace(/\n/g, "\r\n"), truncated: false });

function fake(files: Record<string, object>, git: Record<string, object> = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const call = async (name: string, input: Record<string, unknown>) => {
    calls.push([name, input]);
    if (name === "files.read") {
      const file = files[input.path as string];
      if (!file) throw new RpcError(404, "notfound", "fileNotFound", "File or folder not found.");
      return file;
    }
    if (name === "git.status") return { files: [{ path: "new.txt", origPath: "old.txt" }] };
    if (name === "git.file") return git[input.path as string] ?? { missing: true };
    if (name === "git.branches") return { head: "main", branches: [{ name: "main", hash: "abcdef1", remote: false }] };
    return [];
  };
  return { call: call as never, calls };
}

const changes = (path: string): Route => ({ kind: "changes", project: "p", path });
const compare: Route = { kind: "diff", left: { project: "p", path: "a.txt" }, right: { project: "p", path: "b.txt" } };

describe("diff sides", () => {
  test("a renamed file is compared with its old path against HEAD only", async () => {
    const s = fake({ "new.txt": read(after) }, { "old.txt": { text: before } });
    expect(await loadSides(s.call, changes("new.txt") as never, "head")).toEqual({ before, after, truncated: false });
    await loadSides(s.call, changes("new.txt") as never, "abcdef1");
    expect(s.calls.at(-2)).toEqual(["git.file", { root: "p", path: "new.txt", from: "commit", commit: "abcdef1" }]);
  });

  test("a deleted file and a file missing in the base compare with empty text", async () => {
    const s = fake({ "x.txt": read(after) }, { "gone.txt": { text: before } });
    expect(await loadSides(s.call, changes("gone.txt") as never, "index")).toEqual({ before, after: "", truncated: false });
    expect(await loadSides(s.call, changes("x.txt") as never, "index")).toEqual({ before: "", after, truncated: false });
  });

  test("messages", async () => {
    const s = fake({ "a.txt": read(before), "b.txt": { binary: true }, "x.txt": read(before) }, { "x.txt": { text: before }, "b.txt": { tooLarge: true } });
    expect(await loadSides(s.call, changes("x.txt") as never, "head")).toEqual({ message: "No uncommitted changes." });
    expect(await loadSides(s.call, changes("x.txt") as never, "index")).toEqual({ message: "No differences." });
    expect(await loadSides(s.call, changes("b.txt") as never, "head")).toEqual({ message: "Binary files have no diff." });
    expect(await loadSides(s.call, compare as never, "head")).toEqual({ message: "Binary files can't be compared." });
  });
});

describe("diff tab", () => {
  function mount(route: Route) {
    const opened: unknown[] = [];
    const s = fake({ "a.txt": read(before), "b.txt": read(after), "new.txt": read(after) }, { "old.txt": { text: before } });
    const state = {
      deps: { call: s.call, setting: () => undefined },
      changes: { on: () => () => {} },
      workspace: { openFile: (...args: unknown[]) => opened.push(args) },
    } as unknown as ExplorerState;
    const tab: Tab<Route> = { id: "t1", route, back: [], forward: [] };
    const host = document.createElement("div");
    document.body.append(host);
    view = mountDiffTab(state, host, tab);
    view.shown?.(true);
    return { ...s, opened };
  }
  const counts = () => [$(".nc-dv-count").textContent, $(".ex-diff-lines").textContent];

  test("compares a pair, steps through the hunks and opens the right side", async () => {
    const s = mount(compare);
    await settle();
    expect(counts()).toEqual(["1 of 2", "+2 −1"]);
    $('[data-act="next"]').click();
    expect(counts()[0]).toBe("2 of 2");
    $('[data-act="open"]').click();
    expect(s.opened).toEqual([[{ project: "p", path: "b.txt" }, { line: 5 }]]);
    $<HTMLInputElement>('input[value="split"]').click();
    expect(document.querySelectorAll(".cm-editor")).toHaveLength(2);
    expect(counts()[1]).toBe("+2 −1");
  });

  test("Show diff offers the bases", async () => {
    mount(changes("new.txt"));
    await settle();
    expect([...$<HTMLSelectElement>("select").options].map((o) => o.value)).toEqual(["head", "index", "abcdef1"]);
    expect(counts()).toEqual(["1 of 2", "+2 −1"]);
  });
});
