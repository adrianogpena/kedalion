import { describe, expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { useDom } from "../../ui/test/dom";
import { createEditor, createViewer, type EditorCursor, VIEWER_HIGHLIGHT_LIMIT } from "../src";

useDom();

const host = () => {
  const el = document.createElement("div");
  document.body.append(el);
  return el;
};

describe("createEditor", () => {
  test("value, setValue and onChange", () => {
    const el = host();
    const changes: string[] = [];
    const editor = createEditor(el, { value: "a", onChange: (v) => changes.push(v) });
    expect(editor.getValue()).toBe("a");
    editor.setValue("b");
    expect(editor.getValue()).toBe("b");
    expect(changes).toEqual([]);
    editor.destroy();
  });

  test("options switch live", () => {
    const el = host();
    const editor = createEditor(el, { value: "x", options: { lineNumbers: true, wordWrap: true } });
    expect(el.querySelector(".cm-lineNumbers")).not.toBeNull();
    expect(el.querySelector(".cm-lineWrapping")).not.toBeNull();
    editor.setOptions({ lineNumbers: false, wordWrap: false });
    expect(el.querySelector(".cm-lineNumbers")).toBeNull();
    expect(el.querySelector(".cm-lineWrapping")).toBeNull();
    editor.setOptions({ lineNumbers: true });
    expect(el.querySelector(".cm-lineNumbers")).not.toBeNull();
    editor.destroy();
  });

  test("language loads lazily and highlights", async () => {
    const el = host();
    const editor = createEditor(el, { value: "const a = 1;", language: "ts" });
    await new Promise((r) => setTimeout(r, 200));
    expect(el.querySelector(".cm-line")?.querySelectorAll("span").length).toBeGreaterThan(0);
    editor.setLanguage(undefined);
    editor.destroy();
  });

  test("onSave and reveal", () => {
    const el = host();
    const editor = createEditor(el, { value: "one\ntwo\nthree" });
    editor.reveal(2, 2);
    editor.reveal(99, 99);
    editor.destroy();
  });

  test("extensions from the caller are swapped live", () => {
    const el = host();
    const mark = (v: string) => EditorView.editorAttributes.of({ "data-mark": v });
    const editor = createEditor(el, { value: "x", extensions: [mark("a")] });
    const attr = () => el.querySelector(".cm-editor")?.getAttribute("data-mark") ?? null;
    expect(attr()).toBe("a");
    editor.setExtensions([mark("b")]);
    expect(attr()).toBe("b");
    editor.setExtensions([]);
    expect(attr()).toBeNull();
    editor.destroy();
  });

  test("onCursor runs at start and once per frame", async () => {
    const seen: EditorCursor[] = [];
    const editor = createEditor(host(), { value: "one\ntwo", onCursor: (c) => seen.push(c) });
    expect(seen).toEqual([{ line: 1, col: 1, selected: 0, selections: 1 }]);
    editor.reveal(2);
    editor.reveal(99, 3);
    await new Promise((r) => setTimeout(r, 50));
    expect(seen.slice(1)).toEqual([{ line: 2, col: 3, selected: 0, selections: 1 }]);
    editor.destroy();
  });

  test("search opens with a count and closes", async () => {
    const el = host();
    const editor = createEditor(el, { value: "ab ab ab" });
    editor.openSearch("ab");
    await new Promise((r) => setTimeout(r, 50));
    expect(el.querySelector<HTMLInputElement>(".cm-search input[name=search]")?.value).toBe("ab");
    expect(el.querySelector(".cm-search-count")?.textContent).toBe("– of 3");
    editor.closeSearch();
    expect(el.querySelector(".cm-search")).toBeNull();
    editor.destroy();
  });

  test("scroll state restores the selection, clamped", () => {
    const editor = createEditor(host(), { value: "one\ntwo" });
    editor.reveal(2, 2);
    const state = JSON.parse(JSON.stringify(editor.scrollState()));
    editor.reveal(1);
    editor.restoreScroll(state);
    expect(editor.scrollState().ranges).toEqual([[5, 5]]);
    editor.setValue("a");
    editor.restoreScroll(state);
    expect(editor.scrollState().ranges).toEqual([[1, 1]]);
    editor.destroy();
  });

  test("destroy removes the editor", () => {
    const el = host();
    const editor = createEditor(el, { value: "x", language: "json" });
    expect(el.querySelector(".cm-editor")).not.toBeNull();
    editor.destroy();
    expect(el.querySelector(".cm-editor")).toBeNull();
  });
});

describe("createViewer", () => {
  test("marks hit lines and highlights", async () => {
    const el = host();
    const viewer = createViewer(el, { code: "const a = 1;\nlet b;\n", language: "ts", hitLines: [2] });
    const rows = el.querySelectorAll(".ed-line");
    expect(rows.length).toBe(3);
    expect(rows[1]?.getAttribute("data-hit")).toBe("true");
    expect(rows[0]?.getAttribute("data-hit")).toBeNull();
    await new Promise((r) => setTimeout(r, 200));
    expect(rows[0]?.querySelectorAll("span").length).toBeGreaterThan(0);
    viewer.destroy();
    expect(el.querySelector(".ed-viewer")).toBeNull();
  });

  test("text over the limit stays plain", async () => {
    const el = host();
    const viewer = createViewer(el, { code: "a".repeat(VIEWER_HIGHLIGHT_LIMIT + 1), language: "ts" });
    await new Promise((r) => setTimeout(r, 100));
    expect(el.querySelectorAll("span").length).toBe(0);
    viewer.destroy();
  });
});
