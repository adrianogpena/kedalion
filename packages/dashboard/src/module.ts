import { join } from "node:path";
import { createBaseline } from "@kedalion/collectors";
import { defineModule, late, type ModuleContext } from "@kedalion/core";
import { run as procRun } from "@kedalion/proc";
import { catalogRoutes } from "./host/catalog";
import { bindEnvironmentChanged, dashboardDeps, dashboardKinds, dashboardSources } from "./ext/g19";
import { dashboardMigrations, dashboardSettings } from "./ext/g3";
import { connectionRoutes, createConnectionStore, createLayoutStore, layoutRoutes } from "./ext/g4";
import { sourceRoutes, startInvalidation, startWatchers, toCollectorSources } from "./ext/g5";
import { startTickets } from "./ext/g11";
import { registerTicketsRoot } from "./ext/g12";
import type { DashboardRuntime } from "./types";

const runtime = late<DashboardRuntime>("dashboard");

interface Live {
  stops: (() => void)[];
}
let live: Live | undefined;

const text = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Runs one start step; a failure (collectors or files not started) is logged and never fatal. */
async function step(mctx: ModuleContext, what: string, job: () => unknown): Promise<void> {
  try {
    await job();
  } catch (err) {
    mctx.log.warn(`dashboard: ${what} failed: ${text(err)}`);
  }
}

const sources = dashboardSources();

/** The `dashboard` module: connections, layouts, presets, the panel sources and their RPC. Start after collectors, files and git. */
export const dashboardModule = defineModule({
  id: "dashboard",
  routes: [...connectionRoutes(() => runtime.get().connections), ...layoutRoutes(() => runtime.get().layouts), ...sourceRoutes(sources, () => runtime.get()), ...catalogRoutes(dashboardKinds, sources, () => runtime.get())],
  settings: dashboardSettings(),
  migrations: dashboardMigrations(),
  sources: toCollectorSources(sources, () => runtime.get()),
  async start(mctx: ModuleContext) {
    const d = dashboardDeps();
    const fetchFn: typeof fetch = d.fetch ?? (((input, init) => fetch(input, init)) as typeof fetch);
    const runFn = d.run ?? procRun;
    const connections = createConnectionStore({ db: mctx.db, vault: mctx.vault, fetch: fetchFn, run: runFn });
    const layouts = createLayoutStore({ db: mctx.db, vault: mctx.vault, uiState: mctx.ctx.stores.uiState, kinds: dashboardKinds });
    const rt: DashboardRuntime = {
      mctx,
      connections,
      layouts,
      baseline: createBaseline(mctx.db),
      ticketsRoot: join(mctx.home, "tickets"),
      now: d.now ?? Date.now,
      fetch: fetchFn,
      run: runFn,
    };
    runtime.set(rt);
    const stops: (() => void)[] = [];
    live = { stops };

    await step(mctx, "tickets folder", () => registerTicketsRoot(rt));
    await step(mctx, "secret sweep", () => layouts.sweepSecrets());
    await step(mctx, "invalidation", () => {
      const inv = startInvalidation(rt, sources);
      stops.push(inv.stop);
      bindEnvironmentChanged(inv.environmentChanged);
    });
    await step(mctx, "watchers", () => {
      const w = startWatchers(rt, dashboardSources(), dashboardKinds());
      stops.push(w.stop);
      w.sync();
    });
    await step(mctx, "tickets subscriber", () => {
      const t = startTickets(rt);
      stops.push(t.stop);
      t.sync();
    });
  },
  onQuit() {
    bindEnvironmentChanged(undefined);
    const l = live;
    live = undefined;
    if (!l) return;
    for (const stop of l.stops.reverse()) {
      try {
        stop();
      } catch {
        // stopping must not block the quit
      }
    }
  },
});
