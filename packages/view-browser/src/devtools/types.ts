/**
 * Contracts between the DevTools groups (P4c-1b). Shared file: fillers never edit it; a needed
 * change blocks the group with the change named in its finding. Spec: browser.md L316-324.
 */
import type { BrowserConsoleEntry, BrowserNetworkEntry } from "@kedalion/contract/browser";
import type { Signal } from "../../../ui/src/core/signal";
import type { BrowserCtx } from "../ctx";

export type PaneId = "elements" | "sources" | "console" | "network" | "cookies" | "storage" | "rules" | "device";
export type DockSide = "right" | "bottom";

/** Stored in core `ui_state` under `kedalion.browser.ui` as `{devtools: DevtoolsState}`. */
export interface DevtoolsState {
  open: boolean;
  side: DockSide;
  /** Pixels, 280..900 (side `right`). */
  width: number;
  /** Pixels, 120..900 (side `bottom`). */
  height: number;
  tab: PaneId;
}

/** Console and network entries of the shown tab, oldest first. One per dock; the lists follow the active tab. */
export interface LogBook {
  /** A new array per change; emptied on tab change, `logsCleared` and a closed dock. */
  console: Signal<BrowserConsoleEntry[]>;
  network: Signal<BrowserNetworkEntry[]>;
  /** The shown tab's Preserve flag, as the server last said. */
  preserve: Signal<boolean>;
  /** Entries of level `error` in `console`. */
  errorCount: Signal<number>;
  /** Dock open or closed: asks the server for both logs or stops them (message `panes`). */
  setActive(on: boolean): void;
  /** Empties the server log of the shown tab; the list empties when the server says so. Reports its own failure. */
  clear(kind: "console" | "network"): Promise<void>;
  /** Sets the one per-tab flag. Reports its own failure. */
  setPreserve(on: boolean): Promise<void>;
  dispose(): void;
}

export interface DevtoolsCtx {
  browser: BrowserCtx;
  logs: LogBook;
  /** `status.capabilities.devtoolsFrontend`; false hides Elements and Sources and turns source links into plain text. */
  frontend: Signal<boolean>;
  /** Selects a pane tab and opens the dock. */
  show(pane: PaneId): void;
}

/**
 * Builds a pane inside `el` (an empty `.nc-devtools-panel`); returns the disposer. The dock mounts a pane at its first
 * show and keeps it until the dock goes, so filters and marks survive a pane change. `visible` is true while the pane is
 * the selected one and the dock is open: a pane that loads by RPC loads when it turns true and when the active tab changes.
 */
export type MountPane = (el: HTMLElement, dt: DevtoolsCtx, visible: Signal<boolean>) => () => void;

export interface DockHandle {
  /** The host mounts the viewport in here. */
  work: HTMLElement;
  open: Signal<boolean>;
  toggle(): void;
  dispose(): void;
}
