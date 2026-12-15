/**
 * Contracts between the Dashboard view's groups (P4b-1). Shared file: fillers never edit it; a needed
 * change blocks the group with the change named in its finding.
 */
import type { LayoutItem, PanelConfig, PanelKind, SourceState } from "@kedalion/contract/dashboard";

export type { SourceState };

/** A row of a panel or side-panel menu (panel chrome menu, row context menus). */
export interface MenuItem {
  id: string;
  label: string;
  run(): void;
  danger?: boolean;
  disabled?: boolean;
}

/**
 * What the panel host (g3) gives a panel body. Every call is async where it reaches the server.
 * Errors reject with the ui `RpcError` (`packages/ui/src/core/rpc.ts:19-42`).
 */
export interface PanelCtx {
  readonly item: LayoutItem;
  readonly kind: PanelKind;
  /** The cleaned config (defaults applied by the server's `normalise`; secrets are `""|{$vault}`). */
  readonly config: PanelConfig;
  /** RPC `dashboard.<source>.<action>` `{config, payload}`; `source` defaults to `kind.source`. Resolves to the action's reply. */
  act(action: string, payload?: unknown, source?: string): Promise<unknown>;
  /** NDJSON stream `dashboard.<source>.<name>` `{config, payload}` (only `pods.logs` today). Resolves at the end. */
  stream(name: string, payload: unknown, onLine: (line: unknown) => void, signal?: AbortSignal): Promise<void>;
  /** Manual refresh of this panel's collector key (`dashboard.<source>.refresh`). */
  refresh(): Promise<void>;
  /** Merges `patch` into the item's config and saves the whole layout state (`dashboard.layouts.save`). */
  saveConfig(patch: PanelConfig): Promise<void>;
  /** Opens the panel's config dialog (g4). */
  openConfig(): void;
  /** Opens a side panel (g4 host) with a renderer registered by `registerSide`. */
  openSide(type: string, arg: unknown): void;
  /** Sets the chrome's count chip (e.g. open PRs); `undefined` hides it. */
  setCount(n: number | undefined): void;
}

/** A button in the panel header, before collapse (the mock's `+`, reset). */
export interface HeaderAction {
  id: string;
  label: string;
  icon: string;
  run(): void;
}

/** Returned by `PanelRenderer.mount`; the host calls `update` on every `collector.<key>` / `collectorState.<key>` push. */
export interface PanelHandle {
  /** `data` is `undefined` until the first push; `state` is the last `collectorState`. Kinds without a source get one call with both `undefined`. */
  update(data: unknown, state: SourceState | undefined): void;
  /** Extra items for the chrome menu, after the host's own (refresh, configure, rename, move, remove). */
  menu?(): MenuItem[];
  /** Header buttons, read once after mount. */
  headerActions?(): HeaderAction[];
  destroy(): void;
}

/** One panel kind's body. The host draws chrome, gates (error, not set up, loading) and empty states. */
export interface PanelRenderer {
  kind: string;
  mount(body: HTMLElement, ctx: PanelCtx): PanelHandle;
}

export interface SideCtx {
  /** RPC `dashboard.<source>.<action>` `{config, payload}` with the opening panel's config. */
  act(source: string, action: string, payload?: unknown): Promise<unknown>;
  /** The opening panel's config. */
  readonly config: PanelConfig;
  setTitle(title: string): void;
  close(): void;
}

/** A side-panel content type (`pr`, `issue`, `jira`, `ticket`, `pod`, `ctr`, `fx`, `toast`, …), opened via `PanelCtx.openSide`. */
export interface SideRenderer {
  type: string;
  mount(el: HTMLElement, arg: unknown, ctx: SideCtx): { destroy(): void };
}

/** Dialogs and side host (g4), called by the panel host (g3). */
export interface DialogsApi {
  /** Schema-driven config form for `kind.fields`; resolves to the new config (secrets already stored via `dashboard.layouts.secret`) or `undefined` on cancel. */
  configure(item: LayoutItem, kind: PanelKind, layoutId: string): Promise<PanelConfig | undefined>;
  /** "Add panel": catalog plus presets; resolves to the chosen kind and preset (if any) or `undefined`. */
  addPanel(kinds: readonly PanelKind[]): Promise<{ kind: PanelKind; presetId?: string; config?: PanelConfig } | undefined>;
  /** Mounts the side-panel host into the view; one per view. */
  mountSideHost(el: HTMLElement): SideHost;
}

export interface SideHost {
  open(type: string, arg: unknown, ctx: Omit<SideCtx, "setTitle" | "close">): void;
  close(): void;
  destroy(): void;
  toggle(): void;
  isOpen(): boolean;
  /** Calls `cb` with the new state whenever the panel opens or closes. */
  onChange(cb: (open: boolean) => void): void;
}

export type { LayoutItem, PanelConfig, PanelKind };
