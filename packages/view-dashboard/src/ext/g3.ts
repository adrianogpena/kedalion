/**
 * g3: panel host and grid. Spec dashboard.md L14-39 (Panel host, Layouts and presets), L82-94 (Collector and
 * notifications, the subscription part), L250-279 (Screen behaviour, Storage and transport, Empty states).
 * Code in `../host/`.
 */
import type { PanelKind } from "@kedalion/contract/dashboard";
import { subscribeSource as subscribe } from "../host/source";
import { mountView } from "../host/view";
import type { DialogsApi, SourceState } from "../types";

/** Subscribes a panel to its collector source: key via `api.register`, then topics `collector.<key>` and `collectorState.<key>`. Returns the unsubscribe. */
export function subscribeSource(
  source: string,
  config: Record<string, unknown> | undefined,
  on: (data: unknown, state: SourceState | undefined) => void,
): () => void {
  return subscribe(source, config, on);
}

/** Mounts the whole Dashboard view into `el` (header with layout tabs, grid, side host via `dialogs`). Returns the unmount. */
export function mountDashboard(el: HTMLElement, opts: { dialogs: DialogsApi; kinds?: readonly PanelKind[] }): () => void {
  return mountView(el, opts);
}
