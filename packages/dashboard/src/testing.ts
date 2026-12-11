import { createBaseline, notifyChanges } from "@kedalion/collectors";
import { coreMigration1 } from "@kedalion/core";
import { createTestModuleContext, type TestModuleContext } from "@kedalion/core/testing";
import { AppError } from "@kedalion/contract";
import type { ConnectionType, DashboardRuntime, DashboardSettings, LayoutItem, ResolvedConnection, SourceCtx } from "./types";

export const TEST_SETTINGS: DashboardSettings = {
  github: { botLogin: "", rcMarker: "", keepApprovalsRepos: [], policyCheckPattern: "" },
  tickets: {
    columns: ["Open", "In Progress", "In Review", "Done"],
    autoMoveColumns: { openPr: "In Review", readyToMerge: "", merged: "Done" },
    jiraStatusMap: {},
    referencePattern: "",
    referenceLabel: "Ref",
  },
  endpoints: {
    weatherGeocode: "https://geo.test/v1",
    weatherForecast: "https://forecast.test/v1",
    fxDaily: "https://fx.test",
    fxLive: "https://fxlive.test",
  },
  spellcheck: { server: "" },
};

export const testConnection = (type: ConnectionType, over: Partial<ResolvedConnection> = {}): ResolvedConnection => ({
  id: "000000000001",
  type,
  baseUrl: `https://${type}.test`,
  token: "tok",
  headers: { Authorization: "Bearer tok", Accept: "application/json", "User-Agent": "Kedalion" },
  ...over,
});

export interface TestSourceCtx extends SourceCtx {
  mctx: TestModuleContext;
  toasts: { title?: string; body: string; url?: string; scope?: string }[];
  partials: unknown[];
  holds: number[];
  /** Every request made through `ctx.fetch`. */
  requests: { url: string; init?: RequestInit }[];
  /** Delivers to the listeners of `subscribe(topic)`. */
  push(topic: string, data: unknown): void;
}

export interface TestSourceOptions {
  connections?: Partial<Record<ConnectionType, ResolvedConnection>>;
  settings?: Partial<DashboardSettings>;
  /** Answers `ctx.fetch`; default throws. */
  fetch?: (url: string, init?: RequestInit) => Response | Promise<Response>;
  run?: SourceCtx["run"];
  now?: () => number;
  ticketsRoot?: string;
  home?: string;
  projects?: { id: string; path: string }[];
  items?: LayoutItem[];
  /** The fetch config; `notify: false` silences `changes`. */
  config?: { notify?: unknown };
  key?: string;
  /** Migrations run on the in-memory db after the core ones. */
  migrate?: (db: TestModuleContext["db"]) => void;
}

/** A `SourceCtx` with fake HTTP, processes, connections and layouts over an in-memory db (core tables created). */
export function createTestSourceCtx(o: TestSourceOptions = {}): TestSourceCtx {
  const mctx = createTestModuleContext({ home: o.home });
  coreMigration1.up(mctx.db);
  o.migrate?.(mctx.db);
  const toasts: TestSourceCtx["toasts"] = [];
  const partials: unknown[] = [];
  const holds: number[] = [];
  const requests: TestSourceCtx["requests"] = [];
  const listeners = new Map<string, Set<(d: unknown) => void>>();
  const key = o.key ?? `test:${crypto.randomUUID()}`;
  return {
    signal: new AbortController().signal,
    now: o.now ?? Date.now,
    key,
    manual: false,
    partial: (d) => void partials.push(d),
    hold: (ms) => void holds.push(ms),
    async connection(type) {
      const c = o.connections?.[type];
      if (!c) throw new AppError("invalid", "source-not-configured", "The connection is not set up.");
      return c;
    },
    hasConnection: (type) => o.connections?.[type] !== undefined,
    projectRoots: async () => o.projects ?? [],
    ticketsRoot: o.ticketsRoot ?? "tickets-root",
    notify: (t) => void toasts.push(t),
    changes(items, opts, sub) {
      if (o.config?.notify === false) return;
      notifyChanges((t) => void toasts.push(t), sub ? `${key}|${sub}` : key, items, opts);
    },
    subscribe(topic, l) {
      const set = listeners.get(topic) ?? new Set();
      listeners.set(topic, set.add(l));
      return () => void set.delete(l);
    },
    settings: () => ({ ...TEST_SETTINGS, ...o.settings }),
    layouts: { firstItemOfKind: (kind) => o.items?.find((i) => i.kind === kind) },
    db: mctx.db,
    mctx,
    log: mctx.log,
    fetch: (async (input: unknown, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      requests.push({ url, init });
      if (!o.fetch) throw new Error(`Unexpected request: ${url}`);
      return o.fetch(url, init);
    }) as typeof fetch,
    run:
      o.run ??
      (async (cmd) => {
        throw new Error(`Unexpected process: ${cmd}`);
      }),
    toasts,
    partials,
    holds,
    requests,
    push: (topic, d) => {
      for (const l of listeners.get(topic) ?? []) l(d);
    },
  };
}

/** A baseline over the db of a test context. */
export const testBaseline = (mctx: TestModuleContext): DashboardRuntime["baseline"] => createBaseline(mctx.db);
