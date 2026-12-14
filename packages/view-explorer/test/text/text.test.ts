import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { StateField } from "../../../editor/node_modules/@codemirror/state/dist/index.js";
import { EditorView } from "../../../editor/node_modules/@codemirror/view";
import { registerLanguageExtensions } from "../../../editor/src/language-extensions";
import { RpcError } from "../../../ui/src/core/rpc";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { createBuffers } from "../../src/state/buffers";
import type { TextFeature, TextTabOptions, TextTabView } from "../../src/text";
import type { ExplorerState, Layout, Route, Tab } from "../../src/types";

useDom();

let mountTextTab: typeof import("../../src/text").mountTextTab;
beforeAll(async () => {
  await import("../../../nocturne/src/split-panes.js?w=explorer-text" as string);
  ({ mountTextTab } = await import("../../src/text"));
});

let view: TextTabView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 0));
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const banner = () => $(".nc-banner");

function setup(opts: Partial<TextTabOptions> & { route?: Route; read?: object } = {}) {
  const writes: Record<string, unknown>[] = [];
  let refuse: string | undefined;
  const call = async (name: string, input: Record<string, unknown>) => {
    if (name === "files.read") return { text: "one\r\ntwo\r\n", encoding: "utf8", eol: "CRLF", etag: "e1", hash: "h1", size: 10, mtime: 1, truncated: false, ...opts.read };
    if (name === "files.write") {
      if (refuse && !input.unlock && input.expected) throw new RpcError(409, "invalid", refuse, "refused");
      writes.push(input);
      return { etag: `e${writes.length + 1}`, size: 12, mtime: 2 };
    }
    return { entries: [], ok: true };
  };
  const asked: string[] = [];
  const settings: Record<string, unknown> = { "explorer.autoSave": "off" };
  const deps = {
    call,
    setting: (key: string) => settings[key],
    ask: { confirm: async (o: { title: string }) => (asked.push(o.title), { ok: true }), file: async () => undefined },
    notify: { notice: () => {}, errorBar: () => {} },
    now: () => 0,
  };
  const projects = { list: signal([{ id: "p", name: "Proj", path: "C:/p", position: 0 }]), locate: () => undefined };
  const buffers = createBuffers(deps as never, { changes: { on: () => () => {}, own: () => {} }, projects });
  const lines: number[] = [];
  const workspace = { layout: signal({} as Layout<Route>), takeLine: () => lines.shift() };
  const ui = { state: signal({ sqlSizes: [60, 40] }), patch: () => {} };
  const state = { deps, buffers, projects, workspace, ui } as unknown as ExplorerState;
  const tab: Tab<Route> = { id: "t1", route: opts.route ?? { kind: "file", project: "p", path: "a.txt" }, back: [], forward: [] };
  const host = document.createElement("div");
  document.body.append(host);
  view = mountTextTab(state, host, tab, { setSetting: () => {}, ...opts });
  const cm = () => EditorView.findFromDOM($(".cm-editor"))!;
  const type = (text: string) => cm().dispatch({ changes: { from: 0, insert: text } });
  const save = () => cm().contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
  return { buffers, writes, asked, lines, workspace, cm, type, save, refuse: (code?: string) => void (refuse = code), buffer: () => buffers.of("t1")! };
}

describe("text tab", () => {
  test("opens the file, shows the status bar and saves an edit with Ctrl+S", async () => {
    const s = setup();
    await settle();
    expect(s.cm().state.doc.toString()).toBe("one\ntwo\n");
    expect($('[data-s="pos"]').textContent).toBe("Ln 1, Col 1");
    expect($('[data-s="enc"]').textContent).toBe("UTF-8");
    expect($('[data-s="eol"]').textContent).toBe("CRLF");
    expect($('[data-s="lang"]').textContent).toBe("Plain Text");

    s.type("zero\n");
    expect(s.buffer().dirty.get()).toBe(true);
    s.save();
    await settle();
    expect(s.writes[0]).toMatchObject({ path: "a.txt", text: "zero\r\none\r\ntwo\r\n", expected: { etag: "e1", hash: "h1" } });
    expect(s.buffer().dirty.get()).toBe(false);
  });

  test("a stale save shows the conflict banner and Overwrite writes past it", async () => {
    const compared: string[] = [];
    const s = setup({ compare: (_, draft) => void compared.push(draft) });
    await settle();
    s.refuse("fileChanged");
    s.type("x");
    s.save();
    await settle();
    expect(banner().dataset.key).toBe("stale");
    $('[data-act="compare"]').click();
    expect(compared).toEqual(["xone\ntwo\n"]);
    $('[data-act="overwrite"]').click();
    await settle();
    expect(s.asked).toEqual(["Overwrite the file?"]);
    expect(s.writes[0]!.expected).toBeUndefined();
    expect(banner()).toBeNull();
  });

  test("a read-only file offers the unlock", async () => {
    const s = setup({ read: { readOnly: true } });
    await settle();
    expect($('[data-s="lock"]')).not.toBeNull();
    s.refuse("fileReadOnly");
    s.type("x");
    s.save();
    await settle();
    expect(banner().dataset.key).toBe("readOnly");
    $('[data-act="unlock"]').click();
    await settle();
    expect(s.writes[0]!.unlock).toBe(true);
    expect(banner()).toBeNull();
  });

  test("a deleted file is re-created after the question, a truncated one is read-only", async () => {
    const s = setup({ read: { truncated: true } });
    await settle();
    expect(banner().dataset.key).toBe("truncated");
    expect(s.cm().state.readOnly).toBe(true);
    s.buffer().banner.set("deleted");
    $('[data-act="recreate"]').click();
    await settle();
    expect(s.asked).toEqual(["Re-create a.txt?"]);
  });

  test("reveals the pending line", async () => {
    const s = setup();
    s.lines.push(2);
    await settle();
    expect($('[data-s="pos"]')).not.toBeNull();
    expect(s.cm().state.doc.lineAt(s.cm().state.selection.main.head).number).toBe(2);
  });

  test("an untitled tab picks its syntax", async () => {
    const s = setup({ route: { kind: "untitled", lang: "text" } });
    const select = $<HTMLSelectElement>(".ex-toolbar select");
    select.value = "json";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(s.buffer().untitled.get()?.lang).toBe("json");
    expect($('[data-s="lang"]').textContent).toBe("JSON");
  });
});

describe("seams", () => {
  test("a panel fills the toolbar and the bottom slot", async () => {
    const log: string[] = [];
    const fake: TextFeature = {
      id: "fake",
      matches: (file) => file.name.endsWith(".txt"),
      mount(ctx) {
        let open = false;
        const controls = document.createElement("select");
        return {
          controls,
          actions: () => [
            {
              id: "fake.run",
              label: "Run",
              primary: true,
              pressed: open,
              run() {
                open = !open;
                ctx.bottom.el.textContent = `results of ${ctx.editor.getValue()}`;
                ctx.bottom.open(open);
                ctx.refresh();
              },
            },
          ],
          destroy: () => void log.push("destroyed"),
        };
      },
    };
    setup({ features: [fake] });
    await settle();
    expect($(".ex-toolbar").hidden).toBe(false);
    expect($(".ex-controls > select")).not.toBeNull();
    expect($(".ex-split").hasAttribute("data-solo")).toBe(true);
    $('[data-act="fake.run"]').click();
    expect($('[data-feature="fake"]').textContent).toBe("results of one\ntwo\n");
    expect($(".ex-split").hasAttribute("data-solo")).toBe(false);
    expect($('[data-act="fake.run"]').getAttribute("aria-pressed")).toBe("true");
    view!.destroy();
    view = undefined;
    expect(log).toEqual(["destroyed"]);
  });

  test("an editor extension registered for the language reaches the editor", async () => {
    const field = StateField.define<string>({ create: () => "on", update: (v) => v });
    const contexts: unknown[] = [];
    const off = registerLanguageExtensions("json", (ctx) => (contexts.push(ctx.tabId), [field as never]));
    const s = setup({ route: { kind: "file", project: "p", path: "a.json" } });
    await settle();
    expect(s.cm().state.field(field as never, false)).toBe("on");
    expect(contexts).toContain("t1");
    off();
    expect(s.cm().state.field(field as never, false)).toBeUndefined();
  });
});
