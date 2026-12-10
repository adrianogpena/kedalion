import { topic } from "@kedalion/contract";
import { defineModule } from "@kedalion/core";
import { setCallerResolver } from "@kedalion/mcp/context";
import { z } from "zod";
import { createCallerResolver } from "./caller";
import { dataMigration1 } from "./migrations";
import { dataDeps, dataRoutes } from "./routes";
import { dataSettings } from "./settings";
import { createDataStore } from "./store";

export const environmentChangedTopic = topic("environment.changed", z.strictObject({ id: z.string() }));

/**
 * The `data` feature module. g15 adds `data.connections.test`, `data.sql.*` and the quit guard, g17 `data.http.*` and the
 * tools: spread their routes after `...dataRoutes` and their tools into `tools` here.
 */
export const dataModule = defineModule({
  id: "data",
  migrations: [dataMigration1],
  routes: [...dataRoutes],
  topics: [environmentChangedTopic],
  settings: dataSettings,
  start(mctx) {
    const store = createDataStore({ db: mctx.db, vault: mctx.vault });
    dataDeps.set({ mctx, store });
    mctx.fill({ stores: { data: store } });
    setCallerResolver(
      createCallerResolver({
        launches: () => mctx.ctx.stores.launches,
        projects: () => mctx.db.all<{ id: string; path: string }>("select id, path from projects"),
      }),
    );
  },
});
