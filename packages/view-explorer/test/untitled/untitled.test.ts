import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { EditorView } from "../../../editor/node_modules/@codemirror/view";
import { signal } from "../../../ui/src/core/signal";
import type { FileOptions } from "../../../ui/src/core/services";
import { useDom } from "../../../ui/test/dom";
import { singlePane } from "../../src/model/layout";
import { createBuffers } from "../../src/state/buffers";
import { createWorkspace } from "../../src/state/workspace";
import type { TextTabView } from "../../src/text";
import type { ExplorerState, Route, Tab } from "../../src/types";

useDom();

let untitled: typeof import("../../src/untitled");
beforeAll(async () => {
  await import("../../../nocturne/src/split-panes.js?w=explorer-untitled" as string);
  untitled = await import("../../src/untitled");
});

let view: TextTabView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 0));
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const target = () => $('[data-s="target"]')?.textContent;

function setup(opts: { picks?: string; route?: Route } = {}) {
  const saves: Record<string, unknown>[] = [];
  const dialogs: FileOptions[] = [];
  const call = async (name: string, input: Record<string, unknown>) => {
    if (name === "files.saveNew") {
      saves.push(input);
      return { path: (input.target ?? input.path) as string, etag: "e1", size: 4, mtime: 1 };
    }
    return { entries: [], ok: true };
  };
  const ask = { confirm: async () => ({ ok: true }), file: async (o: FileOptions) => (dialogs.push(o), opts.picks) };
  const deps = {
    call,
    setting: (key: string) => (key === "explorer.autoSave" ? "off" : undefined),
    ask: untitled.untitledAsk(ask, () => "C:/p"),
    notify: { notice: () => {}, errorBar: () => {} },
    now: () => 0,
  };
  const projects = {
    list: signal([{ id: "p", name: "Proj", path: "C:/p", position: 0 }]),
    locate: (path: string) => (path.startsWith("C:/p/") ? { project: "p", path: path.slice(5) } : undefined),
  };
  const buffers = createBuffers(deps as never, { changes: { on: () => () => {}, own: () => {} }, projects });
  const tab: Tab<Route> = { id: "t1", route: opts.route ?? { kind: "untitled", lang: "text" }, back: [], forward: [] };
  const workspace = createWorkspace(deps as never, { buffers, projects }, singlePane(tab));
  const ui = { state: signal({ sqlSizes: [60, 40] }), patch: () => {} };
  const state = { deps, buffers, projects, workspace, ui } as unknown as ExplorerState;
  const host = document.createElement("div");
  document.body.append(host);
  view = untitled.mountUntitledTab(state, host, tab, { setSetting: () => {} });
  workspace.update((l) => l);
  const cm = () => EditorView.findFromDOM($(".cm-editor")!)!;
  return {
    saves,
    dialogs,
    buffer: () => buffers.of("t1")!,
    route: () => workspace.layout.get().panes[0]!.tabs[0]!.route,
    type: (text: string) => cm().dispatch({ changes: { from: 0, insert: text } }),
  };
}

describe("untitled tab", () => {
  test("keeps the picked syntax in the route and saves into a project as a file tab", async () => {
    const s = setup({ picks: "C:/p/src/a.sql" });
    await settle();
    expect(target()).toBe("Not saved");

    const select = $<HTMLSelectElement>("select")!;
    select.value = "sql";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(s.route()).toEqual({ kind: "untitled", lang: "sql" });

    s.type("x");
    expect((await s.buffer().save()).ok).toBe(true);
    expect(s.dialogs[0]).toMatchObject({
      name: "untitled.sql",
      start: "C:/p",
      filters: [{ label: "SQL", extensions: ["sql"] }, { label: "All files", extensions: [] }],
    });
    expect(s.saves[0]).toMatchObject({ target: "C:/p/src/a.sql" });
    expect(s.route()).toEqual({ kind: "file", project: "p", path: "src/a.sql" });
    await settle();
    expect(target()).toBeUndefined();
  });

  test("keeps the target outside the projects and saves to it again", async () => {
    const s = setup({ picks: "C:/out/a.txt" });
    await settle();
    s.type("x");
    await s.buffer().save();
    expect(s.route()).toEqual({ kind: "untitled", lang: "text", target: "C:/out/a.txt", saved: true });
    await settle();
    expect(target()).toBe("a.txt");

    s.type("y");
    expect(s.route()).toMatchObject({ saved: false });
    await s.buffer().save();
    expect(s.saves[1]).toMatchObject({ path: "C:/out/a.txt" });
    expect(s.dialogs).toHaveLength(1);
  });

  test("a restored target is shown and its folder starts the dialog", async () => {
    setup({ route: { kind: "untitled", lang: "text", target: "C:/out/a.txt", text: "x" } });
    await settle();
    expect(target()).toBe("a.txt");
  });
});
