import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { EditorView } from "../../../editor/node_modules/@codemirror/view";
import { commands } from "../../../ui/src/core/registry";
import { useDom } from "../../../ui/test/dom";
import type { KeyCommand } from "../../../ui/src/keys/bindings";
import type { ExplorerHost } from "../../src/host/view";
import { fakeServer } from "./fake-server";

useDom();

let createExplorer: typeof import("../../src/host/view").createExplorer;
beforeAll(async () => {
  await import("../../../nocturne/src/split-panes.js?w=explorer-view" as string);
  ({ createExplorer } = await import("../../src/host/view"));
});

let explorer: ExplorerHost | undefined;
afterEach(() => {
  explorer?.destroy();
  explorer = undefined;
  document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 20));
const run = (id: string) => (commands.get().find((c) => c.id === id) as KeyCommand).run();
const editors = () => [...document.querySelectorAll<HTMLElement>(".cm-editor")].map((el) => EditorView.findFromDOM(el)!);

async function boot(server: ReturnType<typeof fakeServer>) {
  explorer = createExplorer(document, { deps: server.deps(), io: server.io });
  explorer.attach(document.body);
  await explorer.ready;
  await settle();
  return explorer.state;
}

describe("Explorer view", () => {
  test("boot, open, edit, save, split, restore", async () => {
    const server = fakeServer();
    const state = await boot(server);
    expect(document.querySelector(".ex-side")).not.toBeNull();

    const id = state.workspace.openFile({ project: "p1", path: "a.txt" });
    await settle();
    const [cm] = editors();
    expect(cm!.state.doc.toString()).toBe("one\n");

    cm!.dispatch({ changes: { from: 0, insert: "zero\n" } });
    await settle();
    expect(state.buffers.of(id)!.dirty.get()).toBe(true);
    run("explorer.file.save");
    await settle();
    expect(server.files.get("p1:a.txt")!.text).toBe("zero\none\n");
    expect(state.buffers.of(id)!.dirty.get()).toBe(false);

    document.querySelector<HTMLButtonElement>('[data-act="split"]')!.click();
    await settle();
    expect(state.workspace.layout.get().panes.length).toBe(2);
    const before = state.workspace.layout.get().panes.map((p) => p.tabs.map((t) => t.route));

    await state.flush();
    explorer!.destroy();
    document.body.replaceChildren();

    const after = await boot(server);
    expect(after.workspace.layout.get().panes.map((p) => p.tabs.map((t) => t.route))).toEqual(before);
    expect(editors().map((e) => e.state.doc.toString())).toContain("zero\none\n");
    expect(server.errors).toEqual([]);
  });
});
