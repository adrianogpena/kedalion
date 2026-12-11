import { beforeEach, describe, expect, test } from "bun:test";
import { collectorsHost, createBaseline, createHost, createSubscribe, resetNotifyChanges, setBaselineMode, sourceKey } from "@kedalion/collectors";
import { coreMigration1 } from "@kedalion/core";
import { createTestModuleContext } from "@kedalion/core/testing";
import { assembleSources, cleanSourceConfig, createSourceCtx, dropSources, sourceRoutes, startInvalidation, startWatchers, toCollectorSources } from "../../src/ext/g5";
import { sourceError } from "../../src/ext/g3";
import type { ConnectionStore, ConnectionType, DashboardRuntime, DashboardSource, LayoutItem, LayoutStore, PanelKind } from "../../src/types";

interface Item {
  id: string;
  status: string;
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function makeRuntime() {
  const mctx = createTestModuleContext();
  coreMigration1.up(mctx.db);
  const host = createHost({ db: mctx.db, publish: () => {} });
  collectorsHost.set(host);
  mctx.fill({ subscribe: createSubscribe(host) });
  const dropped: string[] = [];
  const connListeners = new Set<(t: ConnectionType) => void>();
  const connections = {
    has: () => true,
    resolve: async (type: ConnectionType) => ({ id: "1", type, baseUrl: `https://${type}.test`, token: "t", headers: {} }),
    dropToken: (b: string) => void dropped.push(b),
    onChange: (cb: (t: ConnectionType) => void) => {
      connListeners.add(cb);
      return () => void connListeners.delete(cb);
    },
  } as unknown as ConnectionStore;
  const state = { items: [] as LayoutItem[] };
  const layoutListeners = new Set<() => void>();
  const layouts = {
    items: () => state.items,
    firstItemOfKind: (k: string) => state.items.find((i) => i.kind === k),
    onChange: (cb: () => void) => {
      layoutListeners.add(cb);
      return () => void layoutListeners.delete(cb);
    },
  } as unknown as LayoutStore;
  const rt: DashboardRuntime = {
    mctx,
    connections,
    layouts,
    baseline: createBaseline(mctx.db),
    ticketsRoot: "tickets",
    now: Date.now,
    fetch: (async () => new Response("")) as unknown as typeof fetch,
    run: (async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, capped: false, aborted: false })) as unknown as DashboardRuntime["run"],
  };
  return {
    rt,
    mctx,
    host,
    dropped,
    state,
    setItems(items: LayoutItem[]) {
      state.items = items;
      for (const l of layoutListeners) l();
    },
    emitConnection: (t: ConnectionType) => {
      for (const l of connListeners) l(t);
    },
    toasts: () => mctx.notifier.log(),
  };
}

function demoSource(over: Partial<DashboardSource> = {}) {
  const data = { items: [{ id: "a", status: "open" }] as Item[], calls: 0, fail: undefined as unknown };
  const source: DashboardSource = {
    id: "demo",
    fields: [
      { key: "notify", type: "boolean", default: true },
      { key: "environment", type: "string", default: "" },
      { key: "name", type: "string", default: "x" },
    ],
    notifies: true,
    connections: ["github"],
    settings: ["dashboard.github"],
    usesEnvironment: true,
    async fetch(config, ctx) {
      data.calls++;
      if (data.fail) throw data.fail;
      await ctx.connection("github");
      ctx.changes(data.items, { key: (i: Item) => i.id, sig: (i: Item) => i.status, title: "Demo", line: (i: Item) => `${i.id} ${i.status}`, panel: "demo" });
      return { items: data.items, name: config.name };
    },
    actions: { echo: (payload, config) => ({ payload, name: config.name }), nothing: () => undefined },
    ...over,
  };
  return { source, data };
}

function setupDemo(over: Partial<DashboardSource> = {}) {
  const r = makeRuntime();
  const { source, data } = demoSource(over);
  for (const s of toCollectorSources([source], () => r.rt)) r.host.addSource(s);
  return { ...r, source, data };
}

beforeEach(() => {
  resetNotifyChanges();
  setBaselineMode("clean");
});

describe("assembleSources", () => {
  const mk = (id: string, actions?: DashboardSource["actions"]): DashboardSource => ({ id, fields: [], actions });
  test("flattens lists", () => {
    expect(assembleSources([[mk("a")], [mk("b")]]).map((s) => s.id)).toEqual(["a", "b"]);
  });
  test("duplicate, reserved and bad ids", () => {
    expect(() => assembleSources([[mk("a")], [mk("a")]])).toThrow("Invalid or duplicate dashboard source id: a");
    for (const id of ["connections", "layouts", "presets", "Bad_Id", ""]) {
      expect(() => assembleSources([[mk(id)]])).toThrow("Invalid or duplicate dashboard source id");
    }
  });
  test("reserved and bad action names", () => {
    expect(() => assembleSources([[mk("a", { refresh: () => 1 })]])).toThrow("a/refresh");
    expect(() => assembleSources([[mk("a", { Bad: () => 1 })]])).toThrow("a/Bad");
  });
});

describe("cleanSourceConfig", () => {
  test("cleans then normalises", () => {
    const { source } = demoSource({ normalise: (c) => ({ ...c, name: String(c.name).toUpperCase() }) });
    expect(cleanSourceConfig(source, { name: "ab", extra: 1, notify: "yes" })).toEqual({ notify: true, environment: "", name: "AB" });
  });
});

describe("collector sources", () => {
  test("only sources with fetch, passing intervals", () => {
    const { source } = demoSource({ ttl: 5000, minIntervalMs: 1000, unchangedBackoff: true });
    const list = toCollectorSources([source, { id: "plain", fields: [] }], () => makeRuntime().rt);
    expect(list.map((s) => s.id)).toEqual(["demo"]);
    expect(list[0]).toMatchObject({ ttl: 5000, minIntervalMs: 1000, unchangedBackoff: true });
  });

  test("fetch builds the ctx from the collector context", async () => {
    const r = setupDemo();
    const key = r.host.register("demo", { name: "n" });
    await r.host.refresh(key);
    expect(r.host.initial(key)).toEqual({ items: r.data.items, name: "n" });
  });

  test("a source-auth rejection drops the token of the resolved base URL", async () => {
    const r = setupDemo();
    r.data.fail = sourceError("auth", "no");
    const key = r.host.register("demo");
    await r.host.refresh(key);
    expect(r.dropped).toEqual([]);
    r.data.fail = undefined;
    const { source } = demoSource({
      async fetch(_c, ctx) {
        await ctx.connection("github");
        throw sourceError("auth", "denied");
      },
    });
    const r2 = makeRuntime();
    const [cs] = toCollectorSources([source], () => r2.rt);
    await expect(cs!.fetch({}, { signal: new AbortController().signal, partial() {}, now: Date.now, key: "demo:-", manual: false, hold() {} })).rejects.toThrow("denied");
    expect(r2.dropped).toEqual(["https://github.test"]);
  });
});

describe("changes and baselines", () => {
  const fetchOnce = async (r: ReturnType<typeof setupDemo>) => {
    const key = r.host.register("demo");
    await r.host.refresh(key);
    return key;
  };

  test("clean: the first poll seeds silently, a later change toasts", async () => {
    const r = setupDemo();
    await fetchOnce(r);
    expect(r.toasts()).toHaveLength(0);
    r.data.items = [{ id: "a", status: "closed" }];
    await fetchOnce(r);
    expect(r.toasts()).toHaveLength(1);
    expect(r.toasts()[0]).toMatchObject({ view: "dashboard", title: "Demo", url: "kedalion://view?id=dashboard" });
  });

  test("restore: the first poll compares with the persisted baseline", async () => {
    const r = setupDemo();
    const key = sourceKey("demo", cleanSourceConfig(r.source, {}));
    r.mctx.db.run("insert into runtime_state (key, value, updated_at) values (?, ?, 0)", [`collector.baseline.${key}`, JSON.stringify({ a: "open" })]);
    r.data.items = [{ id: "a", status: "closed" }];
    setBaselineMode("restore");
    await fetchOnce(r);
    expect(r.toasts()).toHaveLength(1);
    expect(r.toasts()[0]!.body).toBe("a closed");
  });

  test("ask: nothing seeds or toasts until answered", async () => {
    const r = setupDemo();
    setBaselineMode("ask");
    await fetchOnce(r);
    r.data.items = [{ id: "a", status: "closed" }];
    await fetchOnce(r);
    expect(r.toasts()).toHaveLength(0);
    expect(r.rt.baseline.pending(sourceKey("demo", cleanSourceConfig(r.source, {})))).toBe(true);
  });

  test("notify false silences changes", async () => {
    const r = setupDemo();
    const key = r.host.register("demo", { notify: false });
    await r.host.refresh(key);
    r.data.items = [{ id: "a", status: "closed" }];
    await r.host.refresh(key);
    expect(r.toasts()).toHaveLength(0);
  });

  test("no scope outside a fetch", () => {
    const r = makeRuntime();
    const ctx = createSourceCtx(r.rt, new AbortController().signal);
    ctx.changes([{ id: "a" }], { key: (i) => i.id, sig: () => "", title: "T", line: (i) => i.id });
    ctx.changes([{ id: "b" }], { key: (i) => i.id, sig: () => "", title: "T", line: (i) => i.id });
    expect(r.toasts()).toHaveLength(0);
  });

  test("a sub scope keeps its own state", async () => {
    const r = makeRuntime();
    const { ctx } = (await import("../../src/host/ctx")).buildCtx(r.rt, new AbortController().signal, { key: "demo:-" });
    const opts = { key: (i: Item) => i.id, sig: (i: Item) => i.status, title: "T", line: (i: Item) => i.id };
    ctx.changes([{ id: "a", status: "1" }], opts, "x");
    ctx.changes([{ id: "a", status: "1" }], opts, "y");
    ctx.changes([{ id: "a", status: "2" }], opts, "x");
    expect(r.toasts()).toHaveLength(1);
  });

  test("notify adds the Dashboard url when none is given", () => {
    const r = makeRuntime();
    const ctx = createSourceCtx(r.rt, new AbortController().signal);
    ctx.notify({ body: "hi" });
    ctx.notify({ body: "pr", url: "https://x.test/1", scope: "panel:demo" });
    const [b, a] = r.toasts();
    expect(a).toMatchObject({ url: "kedalion://view?id=dashboard" });
    expect(b).toMatchObject({ url: "https://x.test/1", scope: "panel:demo" });
  });

  test("projectRoots and settings", async () => {
    const r = makeRuntime();
    const ctx = createSourceCtx(r.rt, new AbortController().signal);
    expect(await ctx.projectRoots()).toEqual([]);
    expect(ctx.settings().tickets.columns.length).toBeGreaterThan(0);
  });
});

describe("routes", () => {
  test("action returns its value or null, config is cleaned", async () => {
    const r = setupDemo();
    const routes = sourceRoutes([r.source], () => r.rt);
    expect(routes.map((x) => x.def.id).sort()).toEqual(["dashboard.demo.echo", "dashboard.demo.nothing", "dashboard.demo.refresh"]);
    const call = (id: string, input: unknown) => routes.find((x) => x.def.id === id)!.handler(input, { signal: new AbortController().signal, req: new Request("http://x") });
    expect(await call("dashboard.demo.echo", { payload: 5, config: { name: "q", junk: 1 } })).toEqual({ payload: 5, name: "q" });
    expect(await call("dashboard.demo.nothing", {})).toBeNull();
  });

  test("refresh registers, refetches and replies the key", async () => {
    const r = setupDemo();
    const routes = sourceRoutes([r.source], () => r.rt);
    const out = (await routes.find((x) => x.def.id === "dashboard.demo.refresh")!.handler({ config: { name: "z" } }, { signal: new AbortController().signal, req: new Request("http://x") })) as { key: string };
    expect(out.key).toBe(sourceKey("demo", cleanSourceConfig(r.source, { name: "z" })));
    expect(r.data.calls).toBe(1);
  });

  test("sources without fetch have no refresh; streams are stream routes", async () => {
    const source: DashboardSource = {
      id: "logs",
      fields: [],
      streams: {
        tail: async function* () {
          yield 1;
          yield 2;
        },
      },
    };
    const r = makeRuntime();
    const routes = sourceRoutes([source], () => r.rt);
    expect(routes.map((x) => x.def.id)).toEqual(["dashboard.logs.tail"]);
    expect(routes[0]!.def.stream).toBeDefined();
    const out: unknown[] = [];
    for await (const v of routes[0]!.handler({}, { signal: new AbortController().signal, req: new Request("http://x") }) as AsyncIterable<unknown>) out.push(v);
    expect(out).toEqual([1, 2]);
  });

  test("an action rejecting with source-auth drops the token", async () => {
    const source: DashboardSource = {
      id: "gh",
      fields: [],
      actions: {
        go: async (_p, _c, ctx) => {
          await ctx.connection("github");
          throw sourceError("auth", "denied");
        },
      },
    };
    const r = makeRuntime();
    const [route] = sourceRoutes([source], () => r.rt);
    await expect(route!.handler({}, { signal: new AbortController().signal, req: new Request("http://x") })).rejects.toThrow("denied");
    expect(r.dropped).toEqual(["https://github.test"]);
  });
});

describe("watchers", () => {
  const kinds: PanelKind[] = [
    { id: "demo-panel", category: "misc", size: { w: 1, h: 1, minW: 1, minH: 1 }, fields: [], source: "demo" },
    { id: "plain", category: "misc", size: { w: 1, h: 1, minW: 1, minH: 1 }, fields: [] },
  ];
  const item = (id: string, kind: string, config?: Record<string, unknown>): LayoutItem => ({ id, kind, x: 0, y: 0, w: 1, h: 1, config });

  test("registers every item and subscribes the notifying ones, synced on layout change", async () => {
    const r = setupDemo();
    r.state.items = [item("1", "demo-panel", { name: "a" }), item("2", "demo-panel", { name: "b", notify: false }), item("3", "plain")];
    const w = startWatchers(r.rt, [r.source], kinds);
    await flush();
    const agg: { key: string }[][] = [];
    r.host.subscribeAggregate("demo", (items) => void agg.push(items));
    expect(r.host.subscribed("demo")).toHaveLength(1);
    expect(r.data.calls).toBe(1);

    r.setItems([item("2", "demo-panel", { name: "b", notify: false })]);
    await flush();
    expect(r.host.subscribed("demo")).toHaveLength(0);

    r.setItems([item("1", "demo-panel", { name: "a" }), item("4", "demo-panel", { name: "c" })]);
    await flush();
    expect(r.host.subscribed("demo")).toHaveLength(2);
    w.stop();
    expect(r.host.subscribed("demo")).toHaveLength(0);
  });
});

describe("invalidation", () => {
  const prime = async (r: ReturnType<typeof setupDemo>, config?: Record<string, unknown>) => {
    const key = r.host.register("demo", config);
    const off = r.host.subscribe(key, () => {});
    await flush();
    await flush();
    return { key, off };
  };

  test("a connection change of the declared type drops and refetches, resetting the baseline", async () => {
    const r = setupDemo();
    const { key, off } = await prime(r);
    const inv = startInvalidation(r.rt, [r.source]);
    const before = r.data.calls;
    r.emitConnection("jira");
    await flush();
    expect(r.data.calls).toBe(before);
    r.emitConnection("github");
    await flush();
    await flush();
    expect(r.data.calls).toBe(before + 1);
    expect(r.rt.baseline.load(key)).toEqual({ a: "open" });
    inv.stop();
    off();
  });

  test("a config change under a declared prefix drops; other keys do not", async () => {
    const r = setupDemo();
    const { off } = await prime(r);
    const inv = startInvalidation(r.rt, [r.source]);
    const before = r.data.calls;
    await r.mctx.config.patch({ dashboard: { tickets: { referenceLabel: "X" } } });
    await flush();
    expect(r.data.calls).toBe(before);
    await r.mctx.config.patch({ dashboard: { github: { botLogin: "bot" } } });
    await flush();
    await flush();
    expect(r.data.calls).toBe(before + 1);
    inv.stop();
    await r.mctx.config.patch({ dashboard: { github: { botLogin: "other" } } });
    await flush();
    expect(r.data.calls).toBe(before + 1);
    off();
  });

  test("environmentChanged drops only the sources using that environment", async () => {
    const r = setupDemo();
    const a = await prime(r, { environment: "e1" });
    const b = await prime(r, { environment: "e2" });
    const inv = startInvalidation(r.rt, [r.source]);
    const before = r.data.calls;
    await inv.environmentChanged("e1");
    expect(r.data.calls).toBe(before + 1);
    inv.stop();
    a.off();
    b.off();
  });

  test("dropSources resets the baseline of the dropped keys only", async () => {
    const r = setupDemo();
    const a = await prime(r, { name: "a" });
    const b = await prime(r, { name: "b" });
    await dropSources(r.rt, (_s, c) => c.name === "a", [r.source]);
    expect(r.rt.baseline.pending(a.key)).toBe(false);
    expect(r.rt.baseline.load(b.key)).toEqual({ a: "open" });
    a.off();
    b.off();
  });
});
