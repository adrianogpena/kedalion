import { collectorsHost, forgetChanges, stableJson } from "@kedalion/collectors";
import type { Unsubscribe } from "@kedalion/core";
import type { ConnectionType, DashboardRuntime, DashboardSource, PanelKind } from "../types";
import { cleanSourceConfig } from "./sources";

const warn = (rt: DashboardRuntime, message: string) => rt.mctx.log.warn(message);

/** Notification watchers: one subscription per stored item of a notifying source, synced on every layout change. */
export function startWatchers(rt: DashboardRuntime, sources: readonly DashboardSource[], kinds: readonly PanelKind[]): { sync(): void; stop(): void } {
  const byId = new Map(sources.filter((s) => s.fetch).map((s) => [s.id, s] as const));
  const kindSource = new Map(kinds.map((k) => [k.id, k.source] as const));
  const subs = new Map<string, Unsubscribe>();
  let stopped = false;

  const sync = (): void => {
    if (stopped) return;
    const wanted = new Set<string>();
    for (const item of rt.layouts.items()) {
      const sourceId = kindSource.get(item.kind);
      const source = sourceId === undefined ? undefined : byId.get(sourceId);
      if (!source) continue;
      try {
        collectorsHost.get().register(source.id, item.config);
        if (!source.notifies || cleanSourceConfig(source, item.config).notify === false) continue;
        const topic = `${source.id}:${stableJson(item.config ?? {})}`;
        wanted.add(topic);
        if (!subs.has(topic)) subs.set(topic, rt.mctx.ctx.subscribe(topic, () => {}));
      } catch (err) {
        warn(rt, `dashboard watcher for ${item.kind} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    for (const [topic, off] of [...subs]) {
      if (wanted.has(topic)) continue;
      subs.delete(topic);
      off();
    }
  };

  const offLayouts = rt.layouts.onChange(sync);
  sync();
  return {
    sync,
    stop() {
      stopped = true;
      offLayouts();
      for (const off of subs.values()) off();
      subs.clear();
    },
  };
}

/** Drops the cached data of matching keys, resets their baselines, refetches the subscribed ones. */
export async function dropSources(
  rt: DashboardRuntime,
  match: (source: DashboardSource, config: Record<string, unknown>) => boolean,
  sources: readonly DashboardSource[],
): Promise<void> {
  const byId = new Map(sources.map((s) => [s.id, s] as const));
  await collectorsHost.get().drop(({ key, sourceId, config }) => {
    const source = byId.get(sourceId);
    if (!source || !match(source, (config ?? {}) as Record<string, unknown>)) return false;
    rt.baseline.reset(key);
    forgetChanges(key);
    return true;
  });
}

const at = (root: unknown, path: string): unknown => {
  let cur = root;
  for (const part of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
};

/** Subscribes to connection and `dashboard.*` config changes and calls `dropSources`; `environmentChanged(id)` is called by P3. */
export function startInvalidation(rt: DashboardRuntime, sources: readonly DashboardSource[]): { environmentChanged(id: string): Promise<void>; stop: Unsubscribe } {
  const run = (match: (s: DashboardSource, c: Record<string, unknown>) => boolean) =>
    dropSources(rt, match, sources).catch((err) => warn(rt, `dashboard refresh failed: ${err instanceof Error ? err.message : String(err)}`));

  const prefixes = [...new Set(sources.flatMap((s) => s.settings ?? []))];
  const snapshot = (): Map<string, string> => {
    const cfg = rt.mctx.config.get();
    return new Map(prefixes.map((p) => [p, JSON.stringify(at(cfg, p)) ?? ""] as const));
  };
  let last = snapshot();

  const offConnections = rt.connections.onChange((type: ConnectionType) => void run((s) => s.connections?.includes(type) === true));
  const offConfig = rt.mctx.config.onChange((keys) => {
    const next = snapshot();
    const changed = new Set(prefixes.filter((p) => next.get(p) !== last.get(p)));
    last = next;
    for (const k of keys) {
      if (!k.includes(".")) continue;
      for (const p of prefixes) if (p === k || p.startsWith(`${k}.`) || k.startsWith(`${p}.`)) changed.add(p);
    }
    if (changed.size === 0) return;
    void run((s) => (s.settings ?? []).some((p) => changed.has(p)));
  });

  return {
    environmentChanged: (id) => run((s, c) => s.usesEnvironment === true && c.environment === id),
    stop() {
      offConnections();
      offConfig();
    },
  };
}
