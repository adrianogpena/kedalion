import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { coreMigration1, createRegistry, defineModule, hashKey, type HookContext, type ModuleContext, type ModuleDef } from "@kedalion/core";
import type { PlatformPort, StorePort } from "@kedalion/core/ports";
import { agentsModule } from "@kedalion/agents/module";
import { setAgentsSnapshot } from "@kedalion/agents/runtime/snapshot-host";
import { openDb } from "@kedalion/platform/sqlite";
import { appModules, compose, composeHooks } from "../server/compose";
import type { App, AppOptions } from "../server/types";

let home: string;
const apps: App[] = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kd-compose-"));
});
afterEach(() => {
  for (const a of apps.splice(0)) {
    try {
      a.db().close();
    } catch {}
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

function fakePlatform(): PlatformPort {
  const vault = new Map<string, string>();
  return {
    paths: { appHome: home, downloads: home },
    serve: () => ({ port: 0, stop() {} }),
    json: {
      read<T>(file: string, accept?: (v: unknown) => v is T) {
        try {
          const v: unknown = JSON.parse(readFileSync(file, "utf8"));
          return !accept || accept(v) ? (v as T) : undefined;
        } catch {
          return undefined;
        }
      },
      write(file, value) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(value));
      },
    },
    processAlive: () => false,
    showError() {},
    fileperms: { restrict() {} },
    vault: {
      get: (k) => vault.get(k),
      set: (k, v) => void vault.set(k, v),
      remove: (k) => void vault.delete(k),
      available: () => true,
      values: () => [...vault.values()],
    },
    endOfSession() {},
  };
}

const fakeStore = {} as StorePort;

function make(extra: Partial<AppOptions> = {}): App {
  const app = compose({
    home,
    flags: {},
    root: home,
    platform: fakePlatform(),
    store: fakeStore,
    modules: [],
    exit() {},
    ...extra,
  });
  apps.push(app);
  return app;
}

function hook(): HookContext {
  const db = openDb(":memory:");
  return { db, decision: "clean", uncleanCount: 0 } as HookContext;
}

describe("appModules", () => {
  test("start order", () => {
    expect(appModules().map((m) => m.id)).toEqual([
      "core",
      "store",
      "files",
      "git",
      "data",
      "sql",
      "http",
      "kube",
      "mcp",
      "explorer",
      "terminal",
      "agents",
      "browser",
      "collectors",
      "dashboard",
    ]);
  });

  test("terminal starts before agents and the registry builds without a duplicate", () => {
    const ids = appModules().map((m) => m.id);
    expect(ids.indexOf("terminal")).toBeLessThan(ids.indexOf("agents"));
    expect(() => createRegistry(appModules())).not.toThrow();
  });
});

describe("module context", () => {
  test("carries tickets, topic listeners and subscriber counts", () => {
    const seen: ModuleContext[] = [];
    const a = defineModule({ id: "alpha", start: (m) => void seen.push(m) });
    const app = make({ modules: [a] });
    const mctx = app.moduleContext(hook(), a);
    expect(mctx.tickets?.issue()).toMatch(/^[0-9a-f]{32}$/);
    expect(mctx.home).toBe(home);
    expect(mctx.registry).toBe(app.registry);

    const heard: unknown[] = [];
    mctx.topics.on?.("status", (d) => heard.push(d));
    const frames: string[] = [];
    const conn = app.bus.connect((f) => frames.push(f));
    conn.message(JSON.stringify({ op: "sub", topic: "status" }));
    expect(mctx.topics.subscriberCount?.("status")).toBe(1);
    mctx.topics.publish("status", { badges: { x: 1 } });
    expect(heard).toEqual([{ badges: { x: 1 } }]);
    expect(frames.map((f) => JSON.parse(f))).toEqual([{ topic: "status", data: { badges: { x: 1 } } }]);
  });

  test("the first call binds the db and the stores", () => {
    const a = defineModule({ id: "alpha" });
    const app = make({ modules: [a] });
    expect(() => app.db()).toThrow();
    const hctx = hook();
    const mctx = app.moduleContext(hctx, a);
    expect(app.db()).toBe(hctx.db);
    expect(mctx.ctx.stores.projects).toBeDefined();
    expect(mctx.ctx.stores.uiState).toBeDefined();
    expect(mctx.ctx.stores.dialog).toBeDefined();
    expect(app.moduleContext(hook(), a).ctx).toBe(mctx.ctx);
  });

  test("the origin follows the port", () => {
    const app = make();
    expect(app.port()).toBe(0);
    app.setPort(27699);
    expect(app.origin()).toBe("http://127.0.0.1:27699");
  });

  test("config change listeners hear the changed keys", async () => {
    const a = defineModule({ id: "alpha" });
    const app = make({ modules: [a] });
    const mctx = app.moduleContext(hook(), a);
    const keys: string[][] = [];
    mctx.config.onChange((k) => keys.push(k));
    const published: string[] = [];
    app.bus.on("config", (d) => void published.push(...(d as string[])));
    await mctx.config.patch({ appearance: { zoom: 1.25 } });
    expect(keys).toEqual([["appearance"]]);
    expect(published).toEqual(["appearance"]);
  });
});

describe("agents snapshots", () => {
  afterEach(() => setAgentsSnapshot(undefined));

  test("a new subscriber of agents.sessions gets the last published payload first", () => {
    const app = make({ modules: [agentsModule] });
    const rows = [{ id: "s1" }];
    setAgentsSnapshot({ sessions: () => rows, status: () => ({ s1: "running" }), usage: () => undefined, git: () => undefined, accountPrefs: () => undefined });
    const frames: string[] = [];
    const conn = app.bus.connect((f) => frames.push(f));
    conn.message(JSON.stringify({ op: "sub", topic: "agents.sessions" }));
    conn.message(JSON.stringify({ op: "sub", topic: "agents.status" }));
    conn.message(JSON.stringify({ op: "sub", topic: "agents.usage" }));
    expect(frames.map((f) => JSON.parse(f))).toEqual([
      { topic: "agents.sessions", data: rows },
      { topic: "agents.status", data: { s1: "running" } },
    ]);
  });
});

describe("projects topic", () => {
  test("a new subscriber gets the whole list", async () => {
    const a = defineModule({ id: "alpha" });
    const app = make({ modules: [a] });
    const hctx = hook();
    coreMigration1.up(hctx.db);
    app.moduleContext(hctx, a);
    hctx.db.run("insert into projects (id, path, name, position) values ('p1', '/p', 'P', 0)");
    const frames: string[] = [];
    app.bus.connect((f) => frames.push(f)).message(JSON.stringify({ op: "sub", topic: "projects" }));
    await Bun.sleep(0);
    expect(frames.map((f) => JSON.parse(f))).toEqual([{ topic: "projects", data: [{ id: "p1", path: "/p", name: "P", position: 0 }] }]);
  });
});

describe("notifications", () => {
  test("a notification is logged, published and handed to the desktop", () => {
    const shown: { title: string; body?: string }[] = [];
    const app = make({ desktop: { openExternal() {}, toast: (t) => void shown.push(t) } });
    const heard: unknown[] = [];
    app.bus.on("toast", (d) => heard.push(d));
    const entry = app.notifier.notify("explorer", { body: "saved" });
    expect(heard).toEqual([entry]);
    expect(shown).toEqual([{ title: "Kedalion", body: "saved" }]);
    const frames: string[] = [];
    app.bus.connect((f) => frames.push(f)).message(JSON.stringify({ op: "sub", topic: "toast" }));
    expect(JSON.parse(frames[0]!)).toEqual({ topic: "toast", data: [entry] });
  });
});

describe("config and hooks", () => {
  test("config.json written before the modules start is read by the approvals hook", async () => {
    const app = make();
    expect((app.config.get().appearance as { zoom: number }).zoom).toBe(1);
    writeFileSync(join(home, "config.json"), JSON.stringify({ appearance: { zoom: 1.5 } }));
    const hooks = composeHooks(app);
    await hooks.approvals?.();
    expect((app.config.get().appearance as { zoom: number }).zoom).toBe(1.5);
  });

  test("the approvals hook loads the approval store", async () => {
    const app = make();
    const key = "some command";
    expect(app.approvals.isApproved(key)).toBe(false);
    mkdirSync(join(home, "agents"), { recursive: true });
    writeFileSync(join(home, "agents", "approved-hooks.json"), JSON.stringify({ sha256: [hashKey(key)] }));
    await composeHooks(app).approvals?.();
    expect(app.approvals.isApproved(key)).toBe(true);
  });

  test("the hook set names every step that needs no window", () => {
    expect(Object.keys(composeHooks(make())).sort()).toEqual(["agents", "approvals", "files", "mcp", "statusline", "worker"]);
  });
});

describe("shutdown", () => {
  test("onQuit runs in lifecycle order, unknown modules last in reverse start order, a failure is skipped", async () => {
    const order: string[] = [];
    const m = (id: string, fail = false): ModuleDef =>
      defineModule({
        id,
        onQuit() {
          order.push(id);
          if (fail) throw new Error("nope");
        },
      });
    const app = make({ modules: [m("core"), m("zeta"), m("terminal", true), m("alpha"), m("explorer"), m("agents"), m("browser")] });
    await app.quitModules();
    expect(order).toEqual(["explorer", "agents", "terminal", "browser", "core", "alpha", "zeta"]);
  });

  test("exit closes the db, releases the lock and ends through opts.exit", () => {
    const codes: number[] = [];
    const a = defineModule({ id: "alpha" });
    const app = make({ modules: [a], exit: (c) => void codes.push(c) });
    app.moduleContext(hook(), a);
    app.exit(3);
    expect(codes).toEqual([3]);
    expect(() => app.db()).toThrow();
  });
});
