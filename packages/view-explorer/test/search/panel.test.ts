import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { SearchHit } from "@kedalion/contract/explorer";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import type { SearchPanel } from "../../src/search/panel";
import type { ExplorerState } from "../../src/types";

useDom();

let createSearchPanel: typeof import("../../src/search/panel").createSearchPanel;
beforeAll(async () => {
  await import("../../../nocturne/src/search-panel.js?w=explorer-search" as string);
  ({ createSearchPanel } = await import("../../src/search/panel"));
});

let panel: SearchPanel | undefined;
afterEach(() => {
  panel?.close();
  document.body.replaceChildren();
});

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 20));
};

function setup(hits: SearchHit[], opts: { hang?: boolean } = {}) {
  const sent: any[] = [];
  const signals: AbortSignal[] = [];
  const opened: unknown[] = [];
  const revealed: unknown[] = [];
  const copied: string[] = [];
  const state = {
    deps: {
      stream: (_: string, input: any, onLine: (hit: SearchHit) => void, abort: AbortSignal) => {
        sent.push(input);
        signals.push(abort);
        for (const hit of hits) onLine(hit);
        return opts.hang ? new Promise<void>((resolve) => abort.addEventListener("abort", () => resolve())) : Promise.resolve();
      },
      setting: () => undefined,
      notify: { notice: () => {}, errorBar: () => {} },
    },
    ui: { state: signal({ collapsed: false }), patch: () => {} },
    projects: { get: () => ({ name: "Site" }) },
    workspace: { maximized: signal(undefined), openFile: (ref: unknown, o: unknown) => (opened.push([ref, o]), "t") },
  } as unknown as ExplorerState;
  const host = document.createElement("div");
  document.body.append(host);
  panel = createSearchPanel(state, {
    sidebar: {
      focused: () => ({ project: { id: "p" } }) as never,
      cover: (el) => (el ? host.append(el) : host.replaceChildren()),
      reveal: async (ref) => void revealed.push(ref),
    },
    copyText: async (text) => (copied.push(text), true),
  });
  panel.open();
  const input = () => host.querySelector("input")!;
  const key = async (name: string) => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    await settle();
  };
  return {
    host,
    sent,
    signals,
    opened,
    revealed,
    copied,
    input,
    key,
    async search(q: string) {
      input().value = q;
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
    },
    status: () => host.querySelector(".nc-sp-status")!.textContent!.trim(),
    rows: () => [...host.querySelectorAll<HTMLElement>(".nc-hit")],
  };
}

describe("search panel", () => {
  const HITS: SearchHit[] = [
    { path: "src/beta", kind: "dir" },
    { path: "src/a.txt", kind: "file", line: 3, text: "the beta line" },
  ];

  test("streams hits, marks the term and opens at the line", async () => {
    const t = setup(HITS);
    await t.search("beta");
    expect(t.sent).toEqual([{ root: "p", q: "beta", content: true, exclude: [] }]);
    expect(t.status()).toBe("2 results");
    expect(t.rows()[0]!.querySelector("mark")!.textContent).toBe("beta");
    expect(t.rows()[1]!.querySelector(".nc-hit-path")!.textContent).toBe("src/a.txt:3");
    expect(t.rows()[1]!.querySelector(".nc-hit-line mark")!.textContent).toBe("beta");
    t.rows()[1]!.click();
    expect(t.opened).toEqual([[{ project: "p", path: "src/a.txt" }, { preview: true, line: 3 }]]);
  });

  test("a folder hit closes the panel and reveals the folder", async () => {
    const t = setup(HITS);
    await t.search("beta");
    t.rows()[0]!.click();
    expect(t.revealed).toEqual([{ project: "p", path: "src/beta" }]);
    expect(t.host.children).toHaveLength(0);
  });

  test("Escape cancels a running search, then closes", async () => {
    const t = setup([], { hang: true });
    await t.search("x");
    await t.key("Escape");
    expect(t.signals[0]!.aborted).toBe(true);
    expect(t.status()).toContain("Stopped");
    await t.key("Escape");
    expect(t.host.children).toHaveLength(0);
  });

  test("stops at 500 hits", async () => {
    const t = setup(Array.from({ length: 600 }, (_, i): SearchHit => ({ path: `f${i}`, kind: "file" })));
    await t.search("f");
    expect(t.rows()).toHaveLength(500);
    expect(t.status()).toBe("500 results · showing the first 500");
    expect(t.signals[0]!.aborted).toBe(true);
  });

  test("copies path and line from the menu", async () => {
    const t = setup(HITS);
    await t.search("beta");
    t.rows()[1]!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    [...document.querySelectorAll<HTMLElement>(".nc-menu-item")].find((el) => el.textContent!.includes("Copy path:line"))!.click();
    await settle();
    expect(t.copied).toEqual(["src/a.txt:3"]);
  });
});
