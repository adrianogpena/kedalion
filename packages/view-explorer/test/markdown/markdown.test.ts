import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import type { MarkdownTabOptions, RichContext } from "../../src/markdown";
import { linkPath, resolveProjectPath } from "../../src/markdown/paths";
import type { TabView } from "../../src/panes";
import type { ExplorerState, FileRef, Route, Tab } from "../../src/types";

useDom();

let mountMarkdownTab: typeof import("../../src/markdown").mountMarkdownTab;
beforeAll(async () => {
  ({ mountMarkdownTab } = await import("../../src/markdown"));
});

let view: TabView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 0));
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];

const TEXT = [
  "---",
  "title: Notes",
  "---",
  "# One",
  "| a | b |",
  "|---|---|",
  "| 1 | 2 |",
  "",
  "```js",
  "const x = 1;",
  "```",
  "",
  "## Two",
  "[other](../other%20file.md#top) [out](../../x.md) ![pic](img/a.png)",
].join("\n");

function setup(opts: Partial<MarkdownTabOptions> & { settings?: Record<string, unknown> } = {}) {
  const opened: FileRef[] = [];
  const notices: string[] = [];
  const loaded: string[] = [];
  const sources: string[] = [];
  const buffer = {
    status: signal("ready"),
    text: signal(TEXT),
    ref: signal({ project: "p", path: "docs/readme.md" }),
    meta: signal(undefined),
    banner: signal(undefined),
    error: signal(undefined),
    reload: async () => true,
  };
  const ui = { state: signal({ markdownMode: {} as Record<string, "rich" | "source"> }), patch: (p: object) => ui.state.set({ ...ui.state.get(), ...p }) };
  const state = {
    deps: { setting: (key: string) => opts.settings?.[key], notify: { notice: (t: string) => notices.push(t) } },
    buffers: { open: () => buffer, of: () => buffer },
    workspace: { openFile: (ref: FileRef) => (opened.push(ref), "t2") },
    ui,
  } as unknown as ExplorerState;
  const tab: Tab<Route> = { id: "t1", route: { kind: "file", project: "p", path: "docs/readme.md" }, back: [], forward: [] };
  const host = document.createElement("div");
  document.body.append(host);
  view = mountMarkdownTab(state, host, tab, {
    source: (_tab, el) => {
      sources.push("mounted");
      el.append("source");
      return { destroy() {} };
    },
    raw: async (ref) => (loaded.push(ref.path), new Blob(["x"], { type: "image/png" })),
    ...opts,
  });
  const key = (init: KeyboardEventInit) => $(".ex-mdview").dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  return { buffer, ui, opened, notices, loaded, sources, key };
}

describe("markdown paths", () => {
  test("resolves against the file and stays inside the project", () => {
    expect(resolveProjectPath("docs/a.md", "b.png")).toBe("docs/b.png");
    expect(resolveProjectPath("docs/a.md", "/b.png")).toBe("b.png");
    expect(resolveProjectPath("docs/a.md", "../../b.png")).toBeNull();
    expect(linkPath("a%20b.md?x#y")).toBe("a b.md");
  });
});

describe("markdown tab", () => {
  test("rich mode without a rich editor renders headings, table, code and a project image", async () => {
    const s = setup();
    await settle();
    expect($$(".nc-seg label").map((l) => l.textContent)).toEqual(["Rendered", "Source"]);
    expect($(".ex-prose h1").textContent).toBe("One");
    expect($$(".ex-prose table")).toHaveLength(2);
    expect($(".ex-prose pre code").textContent).toContain("const x = 1;");
    expect(s.loaded).toEqual(["docs/img/a.png"]);
    expect($<HTMLImageElement>(".ex-prose img").src).toStartWith("blob:");
    expect(s.sources).toEqual([]);
  });

  test("a relative link opens the project file and one above the root is refused", () => {
    const s = setup();
    const [inside, outside] = $$(".ex-prose a");
    inside!.click();
    expect(s.opened).toEqual([{ project: "p", path: "other file.md" }]);
    outside!.click();
    expect(s.notices).toEqual(["This link leaves the project."]);
  });

  test("the outline follows the scroll", () => {
    setup();
    const tops: Record<string, number> = { One: 0, Two: 300 };
    for (const h of $$(".ex-prose :is(h1,h2)")) h.getBoundingClientRect = () => ({ top: tops[h.textContent!]! - $(".ex-mdscroll").scrollTop }) as DOMRect;
    $(".ex-mdscroll").getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    const current = () => $$(".ex-toc button").map((b) => b.getAttribute("aria-current"));
    $(".ex-mdscroll").dispatchEvent(new Event("scroll"));
    expect(current()).toEqual(["true", "false"]);
    $(".ex-mdscroll").scrollTop = 290;
    $(".ex-mdscroll").dispatchEvent(new Event("scroll"));
    expect(current()).toEqual(["false", "true"]);
  });

  test("Ctrl+Shift+V shows the source and back, and the mode is stored per tab", () => {
    const s = setup();
    s.key({ code: "KeyV", ctrlKey: true, shiftKey: true });
    expect(s.sources).toEqual(["mounted"]);
    expect($(".ex-md").hidden).toBe(true);
    expect(s.ui.state.get().markdownMode).toEqual({ t1: "source" });
    s.key({ code: "KeyV", ctrlKey: true, shiftKey: true });
    expect($(".ex-md").hidden).toBe(false);
  });

  test("zoom stays within 50-200", () => {
    const s = setup();
    for (let i = 0; i < 12; i++) s.key({ code: "Equal", ctrlKey: true, altKey: true });
    expect($("output").textContent).toBe("200%");
  });

  test("a rich editor fills the seam and feeds the outline", () => {
    let ctx: RichContext | undefined;
    let destroyed = false;
    setup({
      rich: (c) => {
        ctx = c;
        const el = document.createElement("h2");
        el.textContent = "Rich";
        c.host.append(el);
        return { headings: () => [{ level: 2, text: "Rich", slug: "rich", el }], destroy: () => void (destroyed = true) };
      },
    });
    expect($$(".nc-seg label").map((l) => l.textContent)).toEqual(["Rich", "Source"]);
    expect(ctx!.readOnly).toBe(false);
    expect($$(".ex-toc button").map((b) => b.title)).toEqual(["Rich"]);
    view!.destroy();
    view = undefined;
    expect(destroyed).toBe(true);
  });
});
