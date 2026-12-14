/** Each seam the data panels and the rich editor plug into, filled by a fake inside the mounted view. */
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { StateField } from "../../../editor/node_modules/@codemirror/state/dist/index.js";
import { EditorView } from "../../../editor/node_modules/@codemirror/view";
import { registerLanguageExtensions } from "../../../editor/src/language-extensions";
import { useDom } from "../../../ui/test/dom";
import { registerRichEditor, registerTabKind, registerTextFeature } from "../../src/host/kinds";
import type { ExplorerHost } from "../../src/host/view";
import { fakeServer } from "./fake-server";

useDom();

let createExplorer: typeof import("../../src/host/view").createExplorer;
beforeAll(async () => {
  await import("../../../nocturne/src/split-panes.js?w=explorer-seams" as string);
  ({ createExplorer } = await import("../../src/host/view"));
});

let explorer: ExplorerHost | undefined;
const offs: Array<() => void> = [];
afterEach(() => {
  explorer?.destroy();
  explorer = undefined;
  for (const off of offs.splice(0)) off();
  document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 20));

async function open(path: string) {
  const server = fakeServer();
  server.files.set(`p1:${path}`, { text: "# one\n", etag: "s1" });
  explorer = createExplorer(document, { deps: server.deps(), io: server.io });
  explorer.attach(document.body);
  await explorer.ready;
  const id = explorer.state.workspace.openFile({ project: "p1", path });
  await settle();
  return { id, state: explorer.state };
}

describe("Explorer seams", () => {
  test("a tab kind", async () => {
    offs.push(registerTabKind("terminal", ({ host }) => ((host.textContent = "fake terminal"), { destroy: () => {} })));
    const { state } = await open("a.txt");
    state.workspace.open({ kind: "terminal", project: "p1", path: "" });
    await settle();
    expect(document.body.textContent).toContain("fake terminal");
  });

  test("toolbar actions and the bottom slot of a text tab", async () => {
    let ran = 0;
    offs.push(
      registerTextFeature({
        id: "fake",
        matches: (file) => file.name.endsWith(".sql"),
        mount(ctx) {
          ctx.bottom.el.textContent = "fake results";
          ctx.bottom.open(true);
          return { actions: () => [{ id: "fake.run", label: "Run", run: () => void ran++ }], destroy: () => {} };
        },
      }),
    );
    await open("a.sql");
    document.querySelector<HTMLButtonElement>('[data-act="fake.run"]')!.click();
    expect(ran).toBe(1);
    expect(document.body.textContent).toContain("fake results");
  });

  test("editor extensions of a language", async () => {
    const field = StateField.define<string>({ create: () => "on", update: (v) => v });
    offs.push(registerLanguageExtensions("json", () => [field as never]));
    await open("a.json");
    const source = document.querySelector<HTMLElement>('input[value="edit"]');
    source?.click();
    await settle();
    const cm = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
    expect(cm.state.field(field, false) as string | undefined).toBe("on");
  });

  test("the rich mode of a Markdown tab", async () => {
    offs.push(registerRichEditor(({ host }) => ((host.textContent = "fake rich"), { headings: () => [], destroy: () => {} })));
    await open("a.md");
    expect(document.body.textContent).toContain("fake rich");
  });
});
