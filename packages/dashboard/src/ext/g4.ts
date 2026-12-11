// g4: connections, layouts and presets. Spec: dashboard.md L30-38, L40-53, L255 (moves), L261-264, L272.
// OLD: kedalion/packages/view-grid/src/connections/{auth,store,routes}.ts, dashboard/model.ts. Code goes in ../connections/ and ../layouts/.
import type { Db, ModuleContext, RouteImpl } from "@kedalion/core";
import type { run } from "@kedalion/proc";
import { notImplemented } from "../skeleton";
import type { ConnectionStore, LayoutStore, PanelKind } from "../types";

export interface ConnectionStoreDeps {
  db: Db;
  vault: ModuleContext["vault"];
  fetch: typeof fetch;
  run: typeof run;
  randomId?: () => string;
}
export function createConnectionStore(_deps: ConnectionStoreDeps): ConnectionStore {
  return notImplemented("g4");
}
/** `dashboard.connections.list|save|delete|test`. */
export function connectionRoutes(_store: () => ConnectionStore): RouteImpl[] {
  return notImplemented("g4");
}

export interface LayoutStoreDeps {
  db: Db;
  vault: ModuleContext["vault"];
  /** Remembers the vault refs ever written (ui_state key `kedalion.dashboard.secretRefs`): the vault port cannot list its keys. */
  uiState: ModuleContext["ctx"]["stores"]["uiState"];
  kinds(): readonly PanelKind[];
}
export function createLayoutStore(_deps: LayoutStoreDeps): LayoutStore {
  return notImplemented("g4");
}
/** `dashboard.layouts.get|save|secret` and `dashboard.presets.get|save`. */
export function layoutRoutes(_store: () => LayoutStore): RouteImpl[] {
  return notImplemented("g4");
}
