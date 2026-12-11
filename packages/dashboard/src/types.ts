import type { Baseline, NotifyChangesOptions } from "@kedalion/collectors";
import type { Db, ModuleContext, ModuleLog, Unsubscribe } from "@kedalion/core";
import type { run } from "@kedalion/proc";
import type {
  ConnectionTest,
  ConnectionType,
  DashboardSettings,
  LayoutItem,
  LayoutState,
  PanelField,
  Preset,
  PublicConnection,
  VaultRef,
} from "@kedalion/contract/dashboard";

/** The wire types live node-free in `@kedalion/contract/dashboard` (P4b-1 skeleton); re-exported here. */
export type {
  ConnectionTest,
  ConnectionType,
  DashboardSettings,
  FieldType,
  LayoutItem,
  LayoutState,
  PanelCategory,
  PanelConfig,
  PanelField,
  PanelKind,
  Preset,
  PublicConnection,
  VaultRef,
} from "@kedalion/contract/dashboard";

/** Tables of migration 1 of `dashboard` (dashboard.md L262-269); the P3 importer reads this list. */
export const DASHBOARD_TABLES = ["dashboard_layout", "dashboard_connection", "tracked_pr", "daily", "meeting", "note_template", "ticket"] as const;

// --- sources (dashboard.md L20-27) ----------------------------------------------------------

export type SourceAction<C = any> = (payload: unknown, config: C, ctx: SourceCtx) => unknown;
/** One value per NDJSON line; `ctx.signal` aborts when the client leaves. */
export type SourceStream<C = any> = (payload: unknown, config: C, ctx: SourceCtx) => AsyncIterable<unknown>;

export interface DashboardSource<C = any, D = any> {
  /** `^[a-z0-9-]+$`; `connections`, `layouts` and `presets` are reserved. */
  id: string;
  fields: readonly PanelField[];
  /** Runs after the generic cleaning; never throws. */
  normalise?(config: C): C;
  /** Poll interval in ms while subscribed; a function sees the last data. Absent = never polled. */
  ttl?: number | ((config: C, data: D | undefined) => number | undefined);
  /** Lowest interval; default 60 000. */
  minIntervalMs?: number;
  /** Stretch x1.5 up to x4 while the data does not change (Tickets and Pods only). */
  unchangedBackoff?: boolean;
  /** The source toasts through `ctx.changes`: stored items whose `config.notify` is not false are watched from module start. */
  notifies?: boolean;
  /** Drop and refetch when a connection of these types changes. */
  connections?: readonly ConnectionType[];
  /** Drop and refetch when a config key with one of these dotted prefixes changes, e.g. `dashboard.github`. */
  settings?: readonly string[];
  /** Drop and refetch when the REST environment in `config.environment` changes. */
  usesEnvironment?: true;
  /** Absent: the source only has actions. */
  fetch?(config: C, ctx: SourceCtx): Promise<D>;
  /** RPC `dashboard.<id>.<name>` with `{config?, payload?}`; `refresh` is reserved. */
  actions?: Record<string, SourceAction<C>>;
  streams?: Record<string, SourceStream<C>>;
}

/** What a source function gets. Tests build it with `createTestSourceCtx` (testing.ts). */
export interface SourceCtx {
  signal: AbortSignal;
  now(): number;
  /** The collector source key during a fetch; "" in actions and streams. */
  key: string;
  /** A manual refresh (resets limits such as the kube proxy restart limit). */
  manual: boolean;
  /** Pushes a part of the answer; a no-op outside `fetch`. */
  partial(data: unknown): void;
  /** The delivered data is fine but a sub-fetch was rate limited: the next poll waits at least this long. */
  hold(ms: number): void;
  /** First connection of the type with its token; rejects with `source-not-configured` (or the gh texts). */
  connection(type: ConnectionType): Promise<ResolvedConnection>;
  hasConnection(type: ConnectionType): boolean;
  projectRoots(): Promise<{ id: string; path: string }[]>;
  /** `<appHome>/tickets`. */
  ticketsRoot: string;
  /** One OS toast of the Dashboard; a toast without `url` opens the Dashboard. */
  notify(toast: { title?: string; body: string; url?: string; scope?: string }): void;
  /** Baseline-aware `notifyChanges` with `scope` = the source key. A no-op when `config.notify` is false or outside `fetch`. */
  changes<T>(items: readonly T[], opts: NotifyChangesOptions<T>, subScope?: string): void;
  /** `ctx.subscribe` of core, e.g. `pods:*`. */
  subscribe(topic: string, listener: (data: unknown) => void): Unsubscribe;
  settings(): DashboardSettings;
  layouts: Pick<LayoutStore, "firstItemOfKind">;
  db: Db;
  mctx: ModuleContext;
  log: ModuleLog;
  fetch: typeof fetch;
  run: typeof run;
}

// --- connections (dashboard.md L40-53) ------------------------------------------------------

export interface ResolvedConnection {
  id: string;
  type: ConnectionType;
  /** No trailing slash. */
  baseUrl: string;
  user?: string;
  token: string;
  /** Authorization, Accept and User-Agent. */
  headers: Record<string, string>;
}

export interface ConnectionInput {
  id?: string;
  type?: unknown;
  name?: unknown;
  baseUrl?: unknown;
  user?: unknown;
  token?: unknown;
  clearToken?: boolean;
}

export interface ConnectionStore {
  list(): PublicConnection[];
  save(input: ConnectionInput): Promise<PublicConnection>;
  remove(id: string): Promise<void>;
  test(id: string, signal?: AbortSignal): Promise<ConnectionTest>;
  resolve(type: ConnectionType): Promise<ResolvedConnection>;
  has(type: ConnectionType): boolean;
  /** Forgets the cached `gh` token (a 401). */
  dropToken(baseUrl: string): void;
  /** After a save or a delete. */
  onChange(cb: (type: ConnectionType) => void): Unsubscribe;
}

export interface LayoutStore {
  /** `unreadable`: the stored rows failed validation and one empty default layout is shown. */
  get(): { state: LayoutState; unreadable: boolean };
  /** Validates (reject whole, path + message), normalises vault refs, writes; returns what was stored. */
  save(state: unknown): Promise<LayoutState>;
  presets(): Preset[];
  savePresets(list: unknown): Promise<Preset[]>;
  /** Stores a panel secret at once and returns the config value. */
  setSecret(layoutId: string, itemId: string, key: string, value: string): Promise<VaultRef | "">;
  /** Items of every layout, active first. */
  items(): LayoutItem[];
  firstItemOfKind(kind: string): LayoutItem | undefined;
  /** Removes the vault entries no stored item names (module start). */
  sweepSecrets(): Promise<void>;
  onChange(cb: () => void): Unsubscribe;
}

// --- runtime --------------------------------------------------------------------------------

/** Built by `start` (g19); the static routes and sources read it through a getter. */
export interface DashboardRuntime {
  mctx: ModuleContext;
  connections: ConnectionStore;
  layouts: LayoutStore;
  baseline: Baseline;
  ticketsRoot: string;
  now(): number;
  fetch: typeof fetch;
  run: typeof run;
}
