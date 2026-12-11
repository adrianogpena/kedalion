// g5: source host. Spec: dashboard.md L14-28, L53, L82-93, L272. OLD: kedalion/packages/view-grid/src/server.ts. Code goes in ../host/.
import type { Source } from "@kedalion/collectors";
import type { RouteImpl, Unsubscribe } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { DashboardRuntime, DashboardSource, PanelKind, SourceCtx } from "../types";

/** Checks ids (regex, reserved, duplicates: `Invalid or duplicate dashboard source id: X`) and action names. */
export function assembleSources(_lists: readonly (readonly DashboardSource[])[]): DashboardSource[] {
  return notImplemented("g5");
}
/** Config of a source: generic cleaning, then `normalise`. */
export function cleanSourceConfig(_source: DashboardSource, _raw: unknown): Record<string, unknown> {
  return notImplemented("g5");
}
/** A `SourceCtx` for an action, a stream or app-lifetime code. */
export function createSourceCtx(_rt: DashboardRuntime, _signal: AbortSignal): SourceCtx {
  return notImplemented("g5");
}
/** The sources with `fetch` as collector sources; `rt` is read at fetch time. */
export function toCollectorSources(_sources: readonly DashboardSource[], _rt: () => DashboardRuntime): Source<any, any>[] {
  return notImplemented("g5");
}
/** `dashboard.<source>.<action>`, streams, and `dashboard.<source>.refresh` for sources with `fetch`. */
export function sourceRoutes(_sources: readonly DashboardSource[], _rt: () => DashboardRuntime): RouteImpl[] {
  return notImplemented("g5");
}
/** Notification watchers: one subscription per stored item of a notifying source, synced on every layout change. */
export function startWatchers(_rt: DashboardRuntime, _sources: readonly DashboardSource[], _kinds: readonly PanelKind[]): { sync(): void; stop(): void } {
  return notImplemented("g5");
}
/** Drops the cached data of matching keys, resets their baselines, refetches the subscribed ones. */
export function dropSources(_rt: DashboardRuntime, _match: (source: DashboardSource, config: Record<string, unknown>) => boolean, _sources: readonly DashboardSource[]): Promise<void> {
  return notImplemented("g5");
}
/** Subscribes to connection and `dashboard.*` config changes and calls `dropSources`; `environmentChanged(id)` is called by P3. */
export function startInvalidation(_rt: DashboardRuntime, _sources: readonly DashboardSource[]): { environmentChanged(id: string): Promise<void>; stop: Unsubscribe } {
  return notImplemented("g5");
}
