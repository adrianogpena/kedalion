import { beforeAll, expect, test } from "bun:test";
import { provide } from "../../../ui/src/core/services";
import { createCtx, defaultUiState } from "../../src/ctx";
import { createAgentsStore } from "../../src/state/store";
import { bindUiState, loadUiState, parseKey, saveUiState, serializeKey, UI_KEYS } from "../../src/sidebar/ui-state";

const errors: Array<string | undefined> = [];
beforeAll(() => {
  provide("notify", { toast() {}, notice() {}, errorBar: (_k, t) => errors.push(t) });
});

const memory = () => {
  const data = new Map<string, unknown>();
  const puts: Array<[string, unknown]> = [];
  return {
    data,
    puts,
    deps: {
      get: async (k: string) => data.get(k) ?? null,
      put: (k: string, v: unknown) => {
        puts.push([k, v]);
        data.set(k, v);
      },
    },
  };
};

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

test("parseKey defaults and clamps malformed values", () => {
  expect(parseKey("widths", { sidebar: 9999 })).toEqual({ sidebar: 520 });
  expect(parseKey("widths", { sidebar: 10 })).toEqual({ sidebar: 220 });
  expect(parseKey("widths", { sidebar: "x" })).toEqual({ sidebar: 260 });
  expect(parseKey("sidebarHidden", { hidden: true })).toBe(true);
  expect(parseKey("sidebarHidden", "no")).toBe(false);
  expect(parseKey("activeProject", { path: "/p" })).toBe("/p");
  expect(parseKey("activeProject", {})).toBeNull();
  expect(parseKey("sections", { collapsed: ["usage", 3], hidden: [] })).toEqual({ collapsed: ["usage"], hidden: [] });
});

test("save then load round trip over the key names of the spec", async () => {
  const m = memory();
  const state = { ...defaultUiState(), widths: { sidebar: 300 }, sidebarHidden: true, activeProject: "/proj", sections: { order: ["sessions", "usage"], collapsed: ["usage"], hidden: [] } };
  saveUiState(state, undefined, m.deps);
  expect([...m.data.keys()].sort()).toEqual(Object.values(UI_KEYS).sort());
  expect(m.data.get("kedalion.agents.widths")).toEqual({ sidebar: 300 });
  expect(m.data.get("kedalion.agents.sidebarHidden")).toEqual({ hidden: true });
  const { stored, failed } = await loadUiState(m.deps);
  expect(failed).toEqual([]);
  expect(stored).toEqual({ widths: { sidebar: 300 }, sidebarHidden: true, activeProject: "/proj", sections: state.sections });
  expect(serializeKey("sections", { ...defaultUiState() })).toEqual({ collapsed: [], hidden: [] });
});

test("a failed key keeps its default and is listed", async () => {
  const m = memory();
  const { stored, failed } = await loadUiState({
    get: async (k) => {
      if (k === UI_KEYS.widths) throw new Error("down");
      return m.data.get(k) ?? null;
    },
    put: m.deps.put,
  });
  expect(failed).toEqual([UI_KEYS.widths]);
  expect(stored.widths).toBeUndefined();
});

test("bindUiState loads into ctx.ui, then saves changed keys only", async () => {
  const m = memory();
  m.data.set(UI_KEYS.widths, { sidebar: 400 });
  const ctx = createCtx(createAgentsStore({ onTopic: () => () => {}, call: (async () => ({})) as never }));
  const stop = bindUiState(ctx, m.deps);
  expect(ctx.ui.get().loaded).toBe(false);
  await flush();
  expect(ctx.ui.get().loaded).toBe(true);
  expect(ctx.ui.get().widths.sidebar).toBe(400);
  expect(m.puts).toHaveLength(0);
  ctx.ui.set({ ...ctx.ui.get(), sidebarHidden: true });
  expect(m.puts).toEqual([[UI_KEYS.sidebarHidden, { hidden: true }]]);
  stop();
});

test("a key set locally before the first load wins over the stored one", async () => {
  const m = memory();
  m.data.set(UI_KEYS.widths, { sidebar: 400 });
  m.data.set(UI_KEYS.sidebarHidden, { hidden: true });
  const ctx = createCtx(createAgentsStore({ onTopic: () => () => {}, call: (async () => ({})) as never }));
  const stop = bindUiState(ctx, m.deps);
  ctx.ui.set({ ...ctx.ui.get(), widths: { sidebar: 333 } });
  await flush();
  expect(ctx.ui.get().widths.sidebar).toBe(333);
  expect(ctx.ui.get().sidebarHidden).toBe(true);
  expect(m.puts).toEqual([[UI_KEYS.widths, { sidebar: 333 }]]);
  stop();
});

test("a failed load shows on the error bar and still turns loaded on", async () => {
  errors.length = 0;
  const ctx = createCtx(createAgentsStore({ onTopic: () => () => {}, call: (async () => ({})) as never }));
  const stop = bindUiState(ctx, {
    get: async () => {
      throw new Error("x");
    },
    put() {},
  });
  await flush();
  expect(ctx.ui.get().loaded).toBe(true);
  expect(ctx.ui.get().widths.sidebar).toBe(260);
  expect(errors.some((e) => typeof e === "string")).toBe(true);
  stop();
});
