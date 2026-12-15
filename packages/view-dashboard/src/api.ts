/**
 * Typed wrappers of the dashboard and collectors routes (shared; real code, not stubs).
 * Routes: packages/dashboard/src/{connections,layouts}/routes.ts, host/routes.ts:115-160;
 * packages/collectors/src/routes.ts:67-72. All reject with the ui `RpcError`.
 */
import type {
  ConnectionTest,
  DashboardOption,
  KindsReply,
  LayoutState,
  PanelConfig,
  PanelKind,
  Preset,
  PublicConnection,
  VaultRef,
} from "@kedalion/contract/dashboard";
import { rpc, rpcStream } from "../../ui/src/core/rpc";

const call = async <T>(id: string, input: unknown): Promise<T> => (await rpc(id, input as never)) as T;

export const api = {
  /** `dashboard.kinds` (g2). */
  kinds: async (): Promise<PanelKind[]> => (await call<KindsReply>("dashboard.kinds", {})).kinds,
  /** `dashboard.options` `{id, config?, payload?}` (g2): picker entries of a `PanelField.options` id. */
  options: async (id: string, config?: PanelConfig, payload?: unknown): Promise<DashboardOption[]> =>
    (await call<{ options: DashboardOption[] }>("dashboard.options", { id, config, payload })).options,

  layouts: {
    get: (): Promise<{ state: LayoutState; unreadable: boolean }> => call("dashboard.layouts.get", {}),
    /** Whole state; rejects whole (`invalid`, with path and message). Returns what was stored. */
    save: (state: LayoutState): Promise<LayoutState> => call("dashboard.layouts.save", { state }),
    /** Stores a panel secret at once; returns the config value to keep. */
    secret: (layoutId: string, itemId: string, key: string, value: string): Promise<VaultRef | ""> =>
      call("dashboard.layouts.secret", { layoutId, itemId, key, value }),
  },
  presets: {
    get: (): Promise<Preset[]> => call("dashboard.presets.get", {}),
    save: (presets: Preset[]): Promise<Preset[]> => call("dashboard.presets.save", { presets }),
  },
  connections: {
    list: (): Promise<PublicConnection[]> => call("dashboard.connections.list", {}),
    /** `token` is write-only; `clearToken` removes it. */
    save: (input: {
      id?: string;
      type?: string;
      name?: string;
      baseUrl?: string;
      user?: string;
      token?: string;
      clearToken?: boolean;
    }): Promise<PublicConnection> => call("dashboard.connections.save", input),
    delete: (id: string): Promise<{ ok: true }> => call("dashboard.connections.delete", { id }),
    test: (id: string): Promise<ConnectionTest> => call("dashboard.connections.test", { id }),
  },

  /** `dashboard.<source>.<action>` `{config, payload}`. */
  action: (source: string, action: string, config: PanelConfig | undefined, payload?: unknown): Promise<unknown> =>
    call(`dashboard.${source}.${action}`, { config, payload }),
  /** NDJSON `dashboard.<source>.<name>`. */
  stream: (
    source: string,
    name: string,
    config: PanelConfig | undefined,
    payload: unknown,
    onLine: (line: unknown) => void,
    signal?: AbortSignal,
  ): Promise<void> => rpcStream(`dashboard.${source}.${name}`, { config, payload } as never, onLine, signal),
  /** `dashboard.<source>.refresh` `{config}` -> `{key}`: refetches and names the collector key. */
  refresh: async (source: string, config: PanelConfig | undefined): Promise<string> =>
    (await call<{ key: string }>(`dashboard.${source}.refresh`, { config })).key,
  /** `collectors.register` `{source, config?}` -> `{key}` without a refetch. */
  register: async (source: string, config: PanelConfig | undefined): Promise<string> =>
    (await call<{ key: string }>("collectors.register", { source, config })).key,
};
