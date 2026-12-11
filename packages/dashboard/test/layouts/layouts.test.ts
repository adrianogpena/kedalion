import { describe, expect, test } from "bun:test";
import { coreMigration1 } from "@kedalion/core";
import { createTestModuleContext } from "@kedalion/core/testing";
import { dashboardMigrations } from "../../src/base/migration";
import { SECRET_REFS_KEY, createLayoutStore, layoutRoutes } from "../../src/ext/g4";
import type { LayoutItem, LayoutState, PanelKind } from "../../src/types";

const KINDS: PanelKind[] = [
  { id: "notes", category: "core", size: { w: 4, h: 4, minW: 2, minH: 2 }, fields: [{ key: "text", type: "text", default: "" }] },
  {
    id: "exchange-rate",
    category: "misc",
    size: { w: 4, h: 4, minW: 2, minH: 3 },
    fields: [{ key: "apiKey", type: "string", default: "", secret: true }],
  },
];

function setup() {
  const mctx = createTestModuleContext();
  coreMigration1.up(mctx.db);
  for (const m of dashboardMigrations()) m.up(mctx.db);
  const store = createLayoutStore({ db: mctx.db, vault: mctx.vault, uiState: mctx.ctx.stores.uiState, kinds: () => KINDS });
  const refs = (): string[] => (mctx.ctx.stores.uiState.get(SECRET_REFS_KEY).value?.refs as string[] | undefined) ?? [];
  return { mctx, store, refs };
}

const item = (id: string, over: Partial<LayoutItem> = {}): LayoutItem => ({ id, kind: "notes", x: 0, y: 0, w: 4, h: 4, ...over });
const state = (layouts: LayoutState["layouts"], active = layouts[0]!.id): LayoutState => ({ active, layouts });
const one = (items: LayoutItem[]) => state([{ id: "default", name: "Main", items }]);

describe("get", () => {
  test("missing state is one default layout and nothing is written", () => {
    const { store, mctx } = setup();
    expect(store.get()).toEqual({ state: { active: "default", layouts: [{ id: "default", name: "Dashboard", items: [] }] }, unreadable: false });
    expect(mctx.db.all("SELECT * FROM dashboard_layout")).toEqual([]);
  });

  test("save and read back, order and active kept", async () => {
    const { store } = setup();
    const s = state(
      [
        { id: "a", name: " A ", items: [item("notes-1")] },
        { id: "b", name: "B", items: [] },
      ],
      "b",
    );
    const saved = await store.save(s);
    expect(saved.layouts[0]!.name).toBe("A");
    expect(store.get()).toEqual({ state: saved, unreadable: false });
    expect(store.get().state.active).toBe("b");
  });

  test("unreadable rows show one empty layout; the first save copies them to broken", async () => {
    const { store, mctx } = setup();
    mctx.db.run("INSERT INTO dashboard_layout (id, kind, name, position, active, body) VALUES ('x', 'layout', 'X', 0, 1, 'not json')");
    const got = store.get();
    expect(got.unreadable).toBe(true);
    expect(got.state.layouts).toHaveLength(1);
    expect(mctx.db.all("SELECT id FROM dashboard_layout WHERE kind = 'layout'")).toHaveLength(1);
    await store.save(one([]));
    const broken = mctx.db.all<{ id: string; body: string }>("SELECT id, body FROM dashboard_layout WHERE kind = 'broken'");
    expect(broken).toEqual([{ id: "broken-1", body: "not json" }]);
    expect(store.get().unreadable).toBe(false);
    await store.save(one([item("notes-1")]));
    expect(mctx.db.all("SELECT id FROM dashboard_layout WHERE kind = 'broken'")).toHaveLength(1);
  });

  test("a row with an unknown kind is unreadable", () => {
    const { store, mctx } = setup();
    mctx.db.run("INSERT INTO dashboard_layout (id, kind, name, position, active, body) VALUES ('x', 'layout', 'X', 0, 1, ?)", [JSON.stringify([item("a", { kind: "gone" })])]);
    expect(store.get().unreadable).toBe(true);
  });
});

describe("save validation", () => {
  const reject = async (raw: unknown, start: string) => {
    const { store } = setup();
    await expect(store.save(raw)).rejects.toMatchObject({ code: "dashboardInvalid", message: expect.stringMatching(new RegExp(`^${start.replace(/[[\].]/g, "\\$&")}`)) });
  };

  test("1 to 20 layouts", async () => {
    await reject({ active: "a", layouts: [] }, "layouts");
    const many = Array.from({ length: 21 }, (_, i) => ({ id: `l${i}`, name: "N", items: [] }));
    await reject({ active: "l0", layouts: many }, "layouts");
    const { store } = setup();
    const ok = await store.save({ active: "l0", layouts: many.slice(0, 20) });
    expect(ok.layouts).toHaveLength(20);
  });

  test("names, duplicate ids, active falls back to the first", async () => {
    await reject({ active: "a", layouts: [{ id: "a", name: "  ", items: [] }] }, "layouts[0].name");
    await reject({ active: "a", layouts: [{ id: "a", name: "x".repeat(41), items: [] }] }, "layouts[0].name");
    await reject({ active: "a", layouts: [{ id: "a", name: "A", items: [] }, { id: "a", name: "B", items: [] }] }, "layouts[1].id");
    const { store } = setup();
    expect((await store.save({ active: "zzz", layouts: [{ id: "a", name: "A", items: [] }] })).active).toBe("a");
  });

  test("50 items at most", async () => {
    const items = Array.from({ length: 51 }, (_, i) => item(`n-${i}`));
    await reject(one(items), "layouts[0].items");
    const { store } = setup();
    expect((await store.save(one(items.slice(0, 50)))).layouts[0]!.items).toHaveLength(50);
  });

  test("bad item path in the message", async () => {
    await reject(one([item("a"), item("b", { kind: "nope" })]), "layouts[0].items[1].kind");
    await reject(one([item("a", { w: 1 })]), "layouts[0].items[0].w");
    await reject(one([item("a", { h: 1 })]), "layouts[0].items[0].h");
    await reject(one([item("a", { x: 10, w: 4 })]), "layouts[0].items[0].x");
    await reject(one([item("a"), item("a")]), "layouts[0].items[1].id");
    await reject(one([item("a", { config: "x" as never })]), "layouts[0].items[0].config");
  });

  test("a plain string in a secret field is refused", async () => {
    await reject(one([item("a", { kind: "exchange-rate", config: { apiKey: "plain" } })]), "layouts[0].items[0].config.apiKey");
  });

  test("a rejected save changes nothing", async () => {
    const { store } = setup();
    await store.save(one([item("a")]));
    await expect(store.save(one([item("a", { kind: "nope" })]))).rejects.toBeDefined();
    expect(store.get().state.layouts[0]!.items).toHaveLength(1);
  });
});

describe("vault refs", () => {
  const secretItem = (id: string, ref: string): LayoutItem => item(id, { kind: "exchange-rate", h: 4, config: { apiKey: { $vault: ref } } });

  test("setSecret stores at the canonical ref and remembers it", async () => {
    const { store, mctx, refs } = setup();
    expect(await store.setSecret("default", "exchange-rate-1", "apiKey", "k1")).toEqual({ $vault: "dashboardPanels:default:exchange-rate-1:apiKey" });
    expect(mctx.vaultValues.get("dashboardPanels:default:exchange-rate-1:apiKey")).toBe("k1");
    expect(refs()).toEqual(["dashboardPanels:default:exchange-rate-1:apiKey"]);
    expect(await store.setSecret("default", "exchange-rate-1", "apiKey", "")).toBe("");
    expect(mctx.vaultValues.size).toBe(0);
    expect(refs()).toEqual([]);
    await expect(store.setSecret("a:b", "i", "k", "v")).rejects.toMatchObject({ code: "dashboardInvalid" });
  });

  test("duplicate: a ref of another place is copied to the canonical one", async () => {
    const { store, mctx } = setup();
    const ref = await store.setSecret("a", "exchange-rate-1", "apiKey", "k1");
    const src = (ref as { $vault: string }).$vault;
    const saved = await store.save(
      state([
        { id: "a", name: "A", items: [secretItem("exchange-rate-1", src)] },
        { id: "a-copy", name: "A copy", items: [secretItem("exchange-rate-1", src)] },
      ]),
    );
    expect(saved.layouts[1]!.items[0]!.config).toEqual({ apiKey: { $vault: "dashboardPanels:a-copy:exchange-rate-1:apiKey" } });
    expect(mctx.vaultValues.get("dashboardPanels:a-copy:exchange-rate-1:apiKey")).toBe("k1");
    expect(mctx.vaultValues.get(src)).toBe("k1");
  });

  test("a missing source ref reads as no key", async () => {
    const { store } = setup();
    const saved = await store.save(one([secretItem("exchange-rate-1", "dashboardPanels:gone:x:apiKey")]));
    expect(saved.layouts[0]!.items[0]!.config).toEqual({ apiKey: "" });
  });

  test("deleting a layout removes its entries at once; a removed item stays until sweep", async () => {
    const { store, mctx, refs } = setup();
    const a = ((await store.setSecret("a", "exchange-rate-1", "apiKey", "ka")) as { $vault: string }).$vault;
    const a2 = ((await store.setSecret("a", "exchange-rate-2", "apiKey", "ka2")) as { $vault: string }).$vault;
    const b = ((await store.setSecret("b", "exchange-rate-1", "apiKey", "kb")) as { $vault: string }).$vault;
    await store.save(
      state([
        { id: "a", name: "A", items: [secretItem("exchange-rate-1", a), secretItem("exchange-rate-2", a2)] },
        { id: "b", name: "B", items: [secretItem("exchange-rate-1", b)] },
      ]),
    );
    await store.save(state([{ id: "a", name: "A", items: [secretItem("exchange-rate-1", a)] }]));
    expect(mctx.vaultValues.has(b)).toBe(false);
    expect(mctx.vaultValues.has(a2)).toBe(true);
    expect(refs()).toContain(a2);
    await store.sweepSecrets();
    expect(mctx.vaultValues.has(a2)).toBe(false);
    expect(mctx.vaultValues.has(a)).toBe(true);
    expect(refs()).toEqual([a]);
  });
});

describe("presets", () => {
  const preset = (id: string, over: Record<string, unknown> = {}) => ({ id, name: "P", kind: "notes", w: 4, h: 3, ...over });

  test("invalid entries dropped one by one; non-array and over 50 rejected", async () => {
    const { store } = setup();
    const list = await store.savePresets([
      preset("p1", { title: "T", icon: "star", config: { text: "x" } }),
      preset("p1"),
      preset("p2", { kind: "nope" }),
      preset("p3", { name: "" }),
      preset("p4", { w: 0 }),
      preset("p5", { kind: "exchange-rate", config: { apiKey: "plain" } }),
      "junk",
      preset("p6"),
    ]);
    expect(list.map((p) => p.id)).toEqual(["p1", "p6"]);
    expect(store.presets()).toEqual(list);
    expect(list[0]).toEqual({ id: "p1", name: "P", kind: "notes", w: 4, h: 3, title: "T", icon: "star", config: { text: "x" } });
    await expect(store.savePresets("x")).rejects.toMatchObject({ code: "dashboardInvalid" });
    await expect(store.savePresets(Array.from({ length: 51 }, (_, i) => preset(`p${i}`)))).rejects.toMatchObject({ code: "dashboardInvalid" });
    expect(store.presets()).toHaveLength(2);
  });

  test("a secret is copied to the preset ref and removed with the preset", async () => {
    const { store, mctx } = setup();
    const src = ((await store.setSecret("a", "exchange-rate-1", "apiKey", "k1")) as { $vault: string }).$vault;
    const list = await store.savePresets([preset("p1", { kind: "exchange-rate", config: { apiKey: { $vault: src } } })]);
    expect(list[0]!.config).toEqual({ apiKey: { $vault: "dashboardPresets:p1:apiKey" } });
    expect(mctx.vaultValues.get("dashboardPresets:p1:apiKey")).toBe("k1");
    await store.savePresets([]);
    expect(mctx.vaultValues.has("dashboardPresets:p1:apiKey")).toBe(false);
    expect(mctx.vaultValues.has(src)).toBe(true);
  });
});

describe("items and routes", () => {
  test("items list the active layout first; firstItemOfKind; onChange", async () => {
    const { store } = setup();
    let n = 0;
    store.onChange(() => n++);
    await store.save(
      state(
        [
          { id: "a", name: "A", items: [item("n-a")] },
          { id: "b", name: "B", items: [item("n-b")] },
        ],
        "b",
      ),
    );
    expect(store.items().map((i) => i.id)).toEqual(["n-b", "n-a"]);
    expect(store.firstItemOfKind("notes")?.id).toBe("n-b");
    expect(store.firstItemOfKind("exchange-rate")).toBeUndefined();
    expect(n).toBe(1);
  });

  test("routes", async () => {
    const { store } = setup();
    const routes = layoutRoutes(() => store);
    expect(routes.map((r) => r.def.id)).toEqual(["dashboard.layouts.get", "dashboard.layouts.save", "dashboard.layouts.secret", "dashboard.presets.get", "dashboard.presets.save"]);
    const by = (id: string) => routes.find((r) => r.def.id === id)!;
    const ctx = { signal: new AbortController().signal } as never;
    await by("dashboard.layouts.save").handler({ state: one([item("a")]) }, ctx);
    const got = (await by("dashboard.layouts.get").handler({}, ctx)) as { unreadable: boolean };
    expect(got.unreadable).toBe(false);
    expect(await by("dashboard.layouts.secret").handler({ layoutId: "default", itemId: "i", key: "apiKey", value: "v" }, ctx)).toEqual({ $vault: "dashboardPanels:default:i:apiKey" });
  });
});
