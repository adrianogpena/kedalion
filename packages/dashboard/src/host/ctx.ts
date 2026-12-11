import { forgetChanges, seedChanges, notifyChanges, type NotifyChangesOptions } from "@kedalion/collectors";
import { readDashboardSettings } from "../base/settings";
import type { ConnectionType, DashboardRuntime, SourceCtx } from "../types";

export const DASHBOARD_URL = "kedalion://view?id=dashboard";

export interface CtxOptions {
  key?: string;
  manual?: boolean;
  partial?: (data: unknown) => void;
  hold?: (ms: number) => void;
  now?: () => number;
  /** The cleaned config of the fetch; `notify: false` silences `changes`. */
  config?: Record<string, unknown>;
}

/** A `SourceCtx` plus the base URLs its `connection` calls resolved (for the 401 token drop). */
export function buildCtx(rt: DashboardRuntime, signal: AbortSignal, o: CtxOptions = {}): { ctx: SourceCtx; bases: Set<string> } {
  const bases = new Set<string>();
  const key = o.key ?? "";
  const config = o.config ?? {};
  const notify: SourceCtx["notify"] = (toast) => {
    rt.mctx.ctx.notifications.notify("dashboard", { ...toast, url: toast.url ?? DASHBOARD_URL });
  };
  const changes = <T>(items: readonly T[], opts: NotifyChangesOptions<T>, sub?: string): void => {
    if (key === "" || config.notify === false) return;
    const scope = sub ? `${key}|${sub}` : key;
    const snapshot: Record<string, string> = {};
    for (const i of items) snapshot[opts.key(i)] = opts.sig(i);
    const r = rt.baseline.consume(scope, snapshot);
    if (r.phase === "wait") return;
    if (r.phase === "seed") forgetChanges(scope);
    else if (r.phase === "compare") seedChanges(scope, (r.previous ?? {}) as Record<string, string>);
    notifyChanges(notify, scope, items, opts);
  };
  const ctx: SourceCtx = {
    signal,
    now: o.now ?? (() => rt.now()),
    key,
    manual: o.manual ?? false,
    partial: o.partial ?? (() => {}),
    hold: o.hold ?? (() => {}),
    async connection(type: ConnectionType) {
      const c = await rt.connections.resolve(type);
      bases.add(c.baseUrl);
      return c;
    },
    hasConnection: (type) => rt.connections.has(type),
    async projectRoots() {
      const list = await rt.mctx.ctx.stores.projects.list();
      return list.map((p) => ({ id: p.id, path: p.path }));
    },
    ticketsRoot: rt.ticketsRoot,
    notify,
    changes,
    subscribe: (topic, listener) => rt.mctx.ctx.subscribe(topic, listener),
    settings: () => readDashboardSettings(rt.mctx.config.get()),
    layouts: { firstItemOfKind: (kind) => rt.layouts.firstItemOfKind(kind) },
    db: rt.mctx.db,
    mctx: rt.mctx,
    log: rt.mctx.log,
    fetch: rt.fetch,
    run: rt.run,
  };
  return { ctx, bases };
}

/** A `SourceCtx` for an action, a stream or app-lifetime code. */
export function createSourceCtx(rt: DashboardRuntime, signal: AbortSignal): SourceCtx {
  return buildCtx(rt, signal).ctx;
}

/** Runs `fn`; a `source-auth` rejection forgets the cached tokens of the base URLs the ctx resolved. */
export async function dropTokenOnAuth<T>(rt: DashboardRuntime, bases: Set<string>, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === "source-auth") for (const b of bases) rt.connections.dropToken(b);
    throw err;
  }
}
