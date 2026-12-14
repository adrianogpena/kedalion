import { afterEach, describe, expect, test } from "bun:test";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import type { RichContext, RichHandle } from "../../src/markdown";
import type { ExplorerState } from "../../src/types";

useDom();

const { richEditor } = await import("../../src/markdown/rich/editor");
const { richValue, splitFrontmatter, isUserEdit, EXTERNAL_META } = await import("../../src/markdown/rich/frontmatter");
const { splitOverflow } = await import("../../src/markdown/rich/format");
const { relativeLinkPath } = await import("../../src/markdown/rich/nav");
const { pickerValue, tokenRanges } = await import("../../src/markdown/rich/code");

const FIXTURES = [
  "---\ntitle: A\ntags: [x]  \n---\n\n# One\n\n*a*  and __b__\n",
  "* star\n* list\n\n1) one\n\n- [ ] open\n- [x] done\n",
  "| a|b |\n|:-|-:|\n| 1 | 2 |\n\n```js {1}\nconst x = 1;\n```\n",
  "[r][ref] ![i](img/a.png)\n\n<p align=\"center\">c</p>\n\n[ref]: http://example.com\n",
];

let handle: RichHandle | undefined;
function unmount(): void {
  handle?.destroy();
  handle = undefined;
  document.body.replaceChildren();
}
afterEach(unmount);

const settle = () => new Promise((r) => setTimeout(r, 20));

async function mount(text: string) {
  const edits: string[] = [];
  const buffer = { text: signal(text), ref: signal({ project: "p", path: "docs/a.md" }), edit: (t: string) => (edits.push(t), buffer.text.set(t)) };
  const host = document.createElement("div");
  const toolbar = document.createElement("div");
  document.body.append(toolbar, host);
  handle = richEditor({
    state: { deps: { setting: () => undefined, notify: {} }, projects: { get: () => undefined } } as unknown as ExplorerState,
    tabId: "t1",
    buffer: buffer as unknown as RichContext["buffer"],
    host,
    toolbar,
    readOnly: false,
    follow: () => {},
    loadImage: async () => new Blob(["x"]),
    changed: () => {},
  });
  await settle();
  const button = (label: string) => toolbar.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  return { buffer, edits, host, toolbar, button };
}

describe("rich editor", () => {
  test("opening a fixture never edits it", async () => {
    for (const text of FIXTURES) {
      const r = await mount(text);
      expect(r.edits).toEqual([]);
      expect(r.buffer.text.get()).toBe(text);
      unmount();
    }
  });

  test("an edit keeps the front matter and undo returns the original bytes", async () => {
    const text = FIXTURES[0]!;
    const r = await mount(text);
    handle!.command!("h2");
    expect(r.edits.at(-1)).toStartWith("---\ntitle: A\ntags: [x]  \n---\n");
    r.button("Undo").click();
    expect(r.buffer.text.get()).toBe(text);
  });

  test("an outside change is shown without counting as an edit", async () => {
    const r = await mount("# One\n");
    r.buffer.text.set("# Two\n");
    expect(r.host.querySelector("h1")!.textContent).toContain("Two");
    expect(r.edits).toEqual([]);
    expect(handle!.headings().map((h) => h.slug)).toEqual(["two"]);
  });

  test("toolbar inserts a table and adds a row", async () => {
    const r = await mount("text\n");
    r.button("Insert table").click();
    const rows = () => r.host.querySelectorAll("tr").length;
    const before = rows();
    expect(before).toBeGreaterThan(0);
    handle!.command!("addTableRow");
    expect(rows()).toBe(before + 1);
    expect(r.buffer.text.get()).toContain("|");
  });
});

describe("rich helpers", () => {
  test("round-trip guard", () => {
    const tr = (docChanged: boolean, meta: Record<string, unknown> = {}) => ({ docChanged, getMeta: (k: string) => meta[k] });
    expect(isUserEdit([tr(true, { [EXTERNAL_META]: true }), tr(true, { addToHistory: false })])).toBe(false);
    expect(isUserEdit([tr(true)])).toBe(true);
    expect(splitFrontmatter("---\nk: v\n...\nText")).toEqual({ front: "---\nk: v\n...\n", body: "Text" });
    expect(richValue("o", "f\n", true, () => "s")).toBe("o");
    expect(richValue("o", "f\n", false, () => "s")).toBe("f\ns");
  });

  test("links, fences and overflow", () => {
    expect(relativeLinkPath("docs/a.md", "img/b c(1).png")).toBe("../img/b%20c%281%29.png");
    expect(pickerValue("js {1}")).toBe("javascript");
    expect(tokenRanges([[{ text: "a", classes: "" }], [{ text: "bc", classes: "k" }]])).toEqual([{ from: 2, to: 4, cls: "k" }]);
    expect(splitOverflow([10, 10, 10], 30, 10, 0)).toBe(3);
    expect(splitOverflow([10, 10, 10], 25, 10, 0)).toBe(1);
  });
});
