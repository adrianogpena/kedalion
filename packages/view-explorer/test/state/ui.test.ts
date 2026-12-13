import { describe, expect, test } from "bun:test";
import { createUiState, type UiStateIo } from "../../src/state/ui";
import type { ExplorerUi } from "../../src/types";

function setup(stored: unknown, load?: () => Promise<unknown>) {
  const saved: ExplorerUi[] = [];
  let flushed = 0;
  const io: UiStateIo = {
    load: load ?? (async () => stored),
    save: (key, value) => {
      expect(key).toBe("kedalion.explorer.ui");
      saved.push(value as ExplorerUi);
    },
    flush: async () => void flushed++,
  };
  return { ui: createUiState(io), saved, flushed: () => flushed };
}

const defaults: ExplorerUi = {
  sizes: [0.25, 0.75],
  collapsed: false,
  expanded: {},
  trees: [],
  treeSizes: [0.5, 0.5],
  sqlSizes: [0.5, 0.5],
  connections: {},
  markdownMode: {},
  showExcluded: {},
};

describe("createUiState", () => {
  test("a failed or invalid value gives the defaults", async () => {
    for (const stored of [undefined, null, 3, []]) {
      const t = setup(stored);
      await t.ui.load();
      expect(t.ui.state.get()).toEqual(defaults);
      expect(t.saved).toEqual([]);
    }
    const t = setup(null, () => Promise.reject(new Error("no")));
    await t.ui.load();
    expect(t.ui.state.get()).toEqual(defaults);
  });

  test("a broken field falls back alone and unknown keys are dropped", async () => {
    const t = setup({
      sizes: [0.5, 0.6],
      collapsed: true,
      expanded: { p: ["p:", "p:a", 4, "q:b"], q: "no" },
      trees: ["a", "b", "c"],
      treeSizes: [0.3, 0.7],
      sqlSizes: [0, 1],
      connections: { p: "c1", q: "bad id" },
      markdownMode: { t1: "rich", t2: "other" },
      showExcluded: { p: true, q: "yes" },
      extra: 1,
    });
    await t.ui.load();
    expect(t.ui.state.get()).toEqual({
      ...defaults,
      collapsed: true,
      expanded: { p: ["p:", "p:a"] },
      treeSizes: [0.3, 0.7],
      connections: { p: "c1" },
      markdownMode: { t1: "rich" },
      showExcluded: { p: true },
    });
  });

  test("keeps the last 2000 expanded nodes per project", async () => {
    const t = setup(undefined);
    await t.ui.load();
    t.ui.patch({ expanded: { p: Array.from({ length: 2005 }, (_, i) => `p:${i}`) } });
    const ids = t.ui.state.get().expanded.p!;
    expect(ids.length).toBe(2000);
    expect(ids[0]).toBe("p:5");
  });

  test("drops the oldest nodes until the value fits 64 KB", async () => {
    const t = setup(undefined);
    await t.ui.load();
    const list = (p: string) => Array.from({ length: 1000 }, (_, i) => `${p}:${"é".repeat(30)}/${i}`);
    t.ui.patch({ expanded: { a: list("a"), b: list("b") } });
    const value = t.saved.at(-1)!;
    const size = new TextEncoder().encode(JSON.stringify(value)).length;
    expect(size).toBeLessThanOrEqual(64 * 1024);
    expect(size).toBeGreaterThan(64 * 1024 - 200);
    expect(value.expanded.a!.at(-1)).toEndWith("/999");
    expect(Math.abs(value.expanded.a!.length - value.expanded.b!.length)).toBeLessThanOrEqual(1);
  });

  test("patch changes the signal at once; nothing is saved before load finished", async () => {
    let give!: (v: unknown) => void;
    const t = setup(null, () => new Promise((resolve) => (give = resolve)));
    const loading = t.ui.load();
    t.ui.patch({ collapsed: true });
    expect(t.ui.state.get().collapsed).toBe(true);
    expect(t.saved).toEqual([]);
    await Promise.resolve();
    give({ sizes: [0.4, 0.6] });
    await loading;
    expect(t.saved).toEqual([{ ...defaults, sizes: [0.4, 0.6], collapsed: true }]);
    t.ui.patch({ collapsed: false });
    expect(t.saved.at(-1)?.collapsed).toBe(false);
    await t.ui.flush();
    expect(t.flushed()).toBe(1);
  });

  test("forget drops the entries of a project", async () => {
    const t = setup({
      expanded: { p: ["p:"], q: ["q:"] },
      trees: ["p", "q"],
      connections: { p: "c", q: "c" },
      showExcluded: { p: true, q: true },
    });
    await t.ui.load();
    t.ui.forget("p");
    expect(t.saved.at(-1)).toEqual({ ...defaults, expanded: { q: ["q:"] }, trees: ["q"], connections: { q: "c" }, showExcluded: { q: true } });
  });
});
