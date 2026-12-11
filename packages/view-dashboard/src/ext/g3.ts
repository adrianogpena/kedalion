/**
 * g3: panel host and grid. Spec dashboard.md L14-39 (Panel host, Layouts and presets), L82-94 (Collector and
 * notifications, the subscription part), L250-279 (Screen behaviour, Storage and transport, Empty states).
 * Mock: dashboard.js:7-215 (state, placement, chrome, drag/resize/keys/undo, layouts), 416-437 is g4; dashboard.css:1-31.
 */
import type { PanelKind } from "@kedalion/contract/dashboard";
import { notImplemented } from "../skeleton";
import type { DialogsApi, SourceState } from "../types";

/** Subscribes a panel to its collector source: key via `api.register`, then topics `collector.<key>` and `collectorState.<key>`. Returns the unsubscribe. */
export function subscribeSource(
  _source: string,
  _config: Record<string, unknown> | undefined,
  _on: (data: unknown, state: SourceState | undefined) => void,
): () => void {
  return notImplemented("g3");
}

/** Mounts the whole Dashboard view into `el` (header with layout tabs, grid, side host via `dialogs`). Returns the unmount. */
export function mountDashboard(_el: HTMLElement, _opts: { dialogs: DialogsApi; kinds?: readonly PanelKind[] }): () => void {
  return notImplemented("g3");
}
