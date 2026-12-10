import { openDb } from "@kedalion/platform/sqlite";
import type { Approvals } from "./approvals";
import { changedKeys, mergePatch, type ConfigValue } from "./config-store";
import { createConfirm } from "./confirm";
import { createContext, createNotifier, type ContextHandle, type Notifier, type SubscribeFn } from "./context";
import type { Log, ModuleLog } from "./log";
import { createRegistry, type ModuleContext, type ModuleDef } from "./registry";
import { createDialog, createProjectsStore, createUiState } from "./stores";

export interface TestModuleContext extends ModuleContext {
  handle: ContextHandle;
  notifier: Notifier;
  /** Everything published through `topics.publish`. */
  published: { name: string; data: unknown }[];
  logged: { level: string; message: string }[];
  vaultValues: Map<string, string>;
  /** The deliver-less confirm answers nothing; use `confirm.ask` only with a `noWindowMs` expectation. */
  dispose(): void;
}

export interface TestModuleContextOptions {
  home?: string;
  config?: ConfigValue;
  modules?: ModuleDef[];
  overrides?: Partial<ModuleContext>;
}

/** A `ModuleContext` over `openDb(":memory:")`, a fake notifier and an in-memory config, for module tests. */
export function createTestModuleContext(options: TestModuleContextOptions = {}): TestModuleContext {
  const db = openDb(":memory:");
  const home = options.home ?? ".";
  const published: { name: string; data: unknown }[] = [];
  const logged: { level: string; message: string }[] = [];
  const modLog: ModuleLog = {
    error: (message) => void logged.push({ level: "error", message }),
    warn: (message) => void logged.push({ level: "warn", message }),
    info: (message) => void logged.push({ level: "info", message }),
    debug: (message) => void logged.push({ level: "debug", message }),
  };
  const log = Object.assign(() => modLog, {
    setLevel: () => {},
    file: "",
    redactor: undefined as never,
  }) as Log;
  const notifier = createNotifier({
    desktop: { notify: () => {} },
    doNotDisturb: () => false,
    publish: (name, data) => void published.push({ name, data }),
  });
  const handle = createContext({
    origin: () => "http://127.0.0.1:0",
    desktop: { openExternal: () => {} },
    notifications: notifier,
    stores: {
      projects: createProjectsStore({ db, takePickedFolder: () => true }),
      uiState: createUiState(db),
      dialog: createDialog({ db, home, platform: "linux" }),
    },
    log,
    approvals: {} as Approvals,
  });

  let current: ConfigValue = options.config ?? {};
  const listeners = new Set<(keys: string[]) => void>();
  const config: ModuleContext["config"] = {
    load: () => ({ changed: false }),
    get: () => current,
    readError: () => undefined,
    async patch(patch) {
      const next = mergePatch(current, patch);
      const keys = changedKeys(current, next);
      current = next;
      for (const cb of listeners) cb(keys);
      return next;
    },
    reload: () => ({ changed: false }),
    onChange(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };

  const vaultValues = new Map<string, string>();
  const registry = createRegistry(options.modules ?? []);
  const subscribers = new Map<string, Set<(data: unknown) => void>>();
  const subscribe: SubscribeFn = (topic, listener) => {
    const set = subscribers.get(topic) ?? new Set();
    set.add(listener);
    subscribers.set(topic, set);
    return () => void set.delete(listener);
  };
  handle.fill({ subscribe, registerRoot: () => {} });

  const mctx: TestModuleContext = {
    ctx: handle.ctx,
    db,
    home,
    config,
    topics: {
      publish(name, data) {
        published.push({ name, data });
        for (const l of subscribers.get(name) ?? []) l(data);
      },
    },
    vault: {
      get: (key) => vaultValues.get(key),
      set: (key, value) => void vaultValues.set(key, value),
      remove: (key) => void vaultValues.delete(key),
    },
    log: modLog,
    confirm: createConfirm({ deliver: () => {}, noWindowMs: 5 }),
    registry,
    fill: handle.fill,
    handle,
    notifier,
    published,
    logged,
    vaultValues,
    dispose: () => db.close(),
    ...options.overrides,
  };
  return mctx;
}
