import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { editorGroup, explorerGroup } from "../../../explorer/src/settings";
import { settingsPages } from "../../../ui/src/core/registry";
import { pageOf, rowExtras, type CustomContext } from "../../../ui/src/settings/row-extras";
import { useDom } from "../../../ui/test/dom";
import { EDITOR_KEYS, EDITOR_PAGE, EXPLORER_KEYS, EXPLORER_PAGE, parseReadingWidth, registerExplorerSettings } from "../../src/settings";

useDom();

const flush = () => new Promise((r) => setTimeout(r, 0));

let off: (() => void) | undefined;
beforeEach(() => {
  off = registerExplorerSettings({ environments: async () => [{ id: "e1", name: "Local" }] });
});
afterEach(() => {
  off?.();
  off = undefined;
});

function mount(key: string, value: unknown) {
  const saved: unknown[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const ctx: CustomContext = { key, value, get: () => undefined, save: async (v) => void saved.push(v) };
  rowExtras[key]!.custom!(host, ctx);
  return { host, saved };
}

describe("pages", () => {
  test("registers both pages with every key of the two groups", () => {
    const page = (id: string) => settingsPages.get().find((p) => p.id === id)!;
    expect(page(EXPLORER_PAGE).title).toBe("Explorer");
    expect(page(EDITOR_PAGE).parent).toBe(EXPLORER_PAGE);
    expect([...EXPLORER_KEYS] as string[]).toEqual(Object.keys(explorerGroup.explorer.shape).map((k) => `explorer.${k}`));
    expect([...EDITOR_KEYS] as string[]).toEqual(Object.keys(editorGroup.editor.shape).map((k) => `editor.${k}`));
    for (const k of EXPLORER_KEYS) expect(pageOf(k)).toBe(EXPLORER_PAGE);
    for (const k of EDITOR_KEYS) expect(pageOf(k)).toBe(EDITOR_PAGE);
    for (const k of [...EXPLORER_KEYS, ...EDITOR_KEYS]) expect(rowExtras[k]!.description).toBeTruthy();
  });

  test("unregister removes pages and extras", () => {
    off?.();
    off = undefined;
    expect(settingsPages.get().some((p) => p.id === EXPLORER_PAGE || p.id === EDITOR_PAGE)).toBe(false);
    expect(rowExtras["editor.tabSize"]).toBeUndefined();
  });
});

describe("controls", () => {
  test("reading width saves characters as a number", () => {
    expect(parseReadingWidth(" 80 ")).toBe(80);
    expect(parseReadingWidth("70%")).toBe("70%");
    const { host, saved } = mount("explorer.markdown.readingWidth", "70%");
    const input = host.querySelector("input")!;
    input.value = "90";
    input.dispatchEvent(new Event("change"));
    expect(saved).toEqual([90]);
  });

  test("curl environment lists the environments and saves the pick", async () => {
    const { host, saved } = mount("explorer.curlEnvironment", "gone");
    await flush();
    const select = host.querySelector("select")!;
    expect([...select.options].map((o) => o.value)).toEqual(["", "e1", "gone"]);
    select.value = "e1";
    select.dispatchEvent(new Event("change"));
    expect(saved).toEqual(["e1"]);
  });
});
