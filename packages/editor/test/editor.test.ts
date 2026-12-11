import { describe, expect, test } from "bun:test";
import { useDom } from "../../ui/test/dom";
import { createEditor, createViewer, VIEWER_HIGHLIGHT_LIMIT } from "../src";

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
