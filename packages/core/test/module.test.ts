import { expect, test } from "bun:test";
import { join } from "node:path";
import { boot } from "../src/boot";
import { late } from "../src/late";
import { coreMigration1 } from "../src/migrations/core-1";
import { MIGRATION_ORDER } from "../src/migration-order";
import { coreModule } from "../src/module";
import { createRegistry, defineModule, discoverModules } from "../src/registry";
import { createTestModuleContext } from "../src/testing";

const migration = (owner: string, tag: string, seen: string[]) => ({ owner, up: () => void seen.push(tag) });

test("migrations are ordered by owner, stable inside an owner", () => {
  const seen: string[] = [];
  const reg = createRegistry([
    defineModule({ id: "z", migrations: [migration("browser", "browser1", seen), migration("data", "data1", seen)] }),
    defineModule({ id: "a", migrations: [migration("core", "core1", seen), migration("data", "data2", seen), migration("agents", "agents1", seen)] }),
  ]);
  for (const m of reg.migrations) m.up(undefined as never);
  expect(seen).toEqual(["core1", "data1", "data2", "agents1", "browser1"]);
  expect([...MIGRATION_ORDER][0]).toBe("core");
});

test("a migration owner outside MIGRATION_ORDER is a startup error", () => {
  expect(() => createRegistry([defineModule({ id: "x", migrations: [{ owner: "nope", up: () => {} }] })])).toThrow("MIGRATION_ORDER");
});

test("late throws notReady until set", () => {
  const v = late<number>("thing");
  expect(v.ready).toBe(false);
  expect(() => v.get()).toThrow("thing is not ready");
  v.set(3);
  expect(v.get()).toBe(3);
});

test("fill({stores}) adds a module store to ctx.stores", () => {
  const m = createTestModuleContext();
  const files = { hello: 1 };
  m.fill({ stores: files as never });
  expect((m.ctx.stores as unknown as { hello: number }).hello).toBe(1);
  m.dispose();
});

test("boot starts the modules once, in order, with their own context, after crash and before hooks", async () => {
  const calls: string[] = [];
  const mk = (id: string) => defineModule({ id, start: () => void calls.push(id) });
  const a = mk("a");
  const b = mk("b");
  const base = createTestModuleContext();
  coreMigration1.up(base.db);
  const events: string[] = [];
  const r = await boot({
    home: "/h",
    backupsDir: "/h/b",
    flags: {},
    platform: { showError: () => {} },
    store: {
      open: () => base.db,
      userVersion: () => 0,
      migrate: () => {},
      backupBeforeMigration: () => {},
      swapRestorePending: () => ({ swapped: false }),
    },
    migrations: [],
    lock: { acquire: async () => true, handOff: async () => {}, release: () => {} },
    listen: async () => ({ port: 1, close: () => {} }),
    openWindow: () => {},
    modules: [a, b],
    moduleContext: (_h, m) => ((events.push(m.id), base) as never),
    hooks: { importer: () => void calls.push("importer") },
  });
  expect(r.status).toBe("started");
  if (r.status === "started") expect(r.steps.slice(5, 9)).toEqual(["crash", "importer", "approvals", "modules"]);
  expect(calls).toEqual(["importer", "a", "b"]);
  expect(events).toEqual(["a", "b"]);
  base.dispose();
});

test("the static core module starts from a test context and answers routes", async () => {
  const { coreHost } = await import("../src/module");
  coreHost.set({ info: () => ({ name: "x" }), openConfigFile: () => {}, exit: () => {} });
  const m = createTestModuleContext({ modules: [coreModule], config: { a: 1 } });
  await coreModule.start?.(m);
  const call = (id: string) => coreModule.routes.find((r) => r.def.id === id)!.handler({}, {} as never);
  expect(call("info")).toEqual({ name: "x" });
  expect(call("config.get")).toEqual({ config: { a: 1 } });
  m.dispose();
});

test("discoverModules finds the core module", async () => {
  const found = await discoverModules(join(import.meta.dir, "..", "..", ".."));
  expect(found.map((d) => d.id)).toContain("core");
  expect(found.map((d) => d.id)).toContain("store");
});
