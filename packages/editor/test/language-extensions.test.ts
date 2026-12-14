import { describe, expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { useDom } from "../../ui/test/dom";
import { createEditor, languageExtensions, registerLanguageExtensions } from "../src";

useDom();

const fake = (ctx: Record<string, unknown>) => [EditorView.editorAttributes.of({ "data-fake": String(ctx.name) })];

describe("language extensions", () => {
  test("lists the factories of one language until off", () => {
    const off = registerLanguageExtensions("ts", fake);
    expect(languageExtensions("typescript", { name: "a" }).length).toBe(1);
    expect(languageExtensions("json", { name: "a" })).toEqual([]);
    expect(languageExtensions(undefined, { name: "a" })).toEqual([]);
    off();
    expect(languageExtensions("typescript", { name: "a" })).toEqual([]);
  });

  test("an open editor follows its language and the registry", () => {
    const el = document.createElement("div");
    document.body.append(el);
    const editor = createEditor(el, { value: "{}", context: { name: "a" } });
    const attr = () => el.querySelector(".cm-editor")?.getAttribute("data-fake") ?? null;
    const off = registerLanguageExtensions("json", fake);
    expect(attr()).toBeNull();
    editor.setLanguage("json");
    expect(attr()).toBe("a");
    off();
    expect(attr()).toBeNull();
    editor.destroy();
  });
});
