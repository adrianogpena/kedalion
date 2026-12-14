import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import type { QuickOpen } from "../../src/search/quick-open";
import type { ExplorerState, NameList } from "../../src/types";

useDom();

let createQuickOpen: typeof import("../../src/search/quick-open").createQuickOpen;
beforeAll(async () => {
  ({ createQuickOpen } = await import("../../src/search/quick-open"));
});

let quick: QuickOpen | undefined;
afterEach(() => {
  quick?.destroy();
  document.body.replaceChildren();
});

function setup() {
  const list = signal<NameList>({ entries: [], at: 0, loading: true });
  const opened: unknown[] = [];
  const state = {
    ui: { state: signal({ trees: ["p"], expanded: {} }) },
    projects: { list: signal([{ id: "p", name: "Site" }]), get: () => ({ name: "Site" }) },
    names: { of: () => list, ensure: async () => {} },
    workspace: { openFile: (ref: unknown, o: unknown) => (opened.push([ref, o]), "t") },
  } as unknown as ExplorerState;
  quick = createQuickOpen(state, { recent: { list: signal([{ project: "p", path: "z.ts" }]) } });
  quick.open();
  const input = () => document.querySelector<HTMLInputElement>(".ex-qo input")!;
  return {
    opened,
    load: () =>
      list.set({ entries: [{ path: "src", kind: "dir" }, { path: "src/a.ts", kind: "file" }, { path: "z.ts", kind: "file" }], at: 1, loading: false }),
    rows: () => [...document.querySelectorAll('.ex-qo [role="option"] small')].map((el) => el.textContent),
    type(value: string) {
      input().value = value;
      input().dispatchEvent(new Event("input", { bubbles: true }));
    },
    key: (name: string, init: KeyboardEventInit = {}) =>
      input().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init })),
  };
}

describe("quick open", () => {
  test("shows recent files until the names arrive, then files with recent first", () => {
    const t = setup();
    expect(t.rows()).toEqual(["z.ts"]);
    t.load();
    expect(t.rows()).toEqual(["z.ts", "src/a.ts"]);
  });

  test("Ctrl+Enter opens the best match to the side and closes", () => {
    const t = setup();
    t.load();
    t.type("a.t");
    t.key("Enter", { ctrlKey: true });
    expect(t.opened).toEqual([[{ project: "p", path: "src/a.ts" }, { side: true }]]);
    expect(document.querySelector(".ex-qo")).toBeNull();
  });
});
