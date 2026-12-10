/// <reference path="../../sql/src/oracledb.d.ts" />
import { topic } from "@kedalion/contract";
import { defineModule } from "@kedalion/core";
import { setCallerResolver } from "@kedalion/mcp/context";
import { clearSchemaCache, pendingTransactionText, setConnectStringParser, sqlRoutes, sqlSessions } from "@kedalion/sql";
import { z } from "zod";
import { createCallerResolver } from "./caller";
import { dataMigration1 } from "./migrations";
import { dataDeps, dataRoutes } from "./routes";
import { dataSettings } from "./settings";
import { setDataHooks } from "./hooks";
import { parseOracleUrl } from "./oracle-url";
import { createDataStore } from "./store";

export const environmentChangedTopic = topic("environment.changed", z.strictObject({ id: z.string() }));

/**
 * The `data` feature module. g17 adds `data.http.*` and the tools: spread their routes after `...sqlRoutes` and their tools
 * into `tools` here.
 */
export const dataModule = defineModule({
  id: "data",
  migrations: [dataMigration1],
  routes: [...dataRoutes, ...sqlRoutes],
  topics: [environmentChangedTopic],
  settings: dataSettings,
  quitGuard: () => pendingTransactionText(),
  async onQuit() {
    if (sqlSessions.ready) await sqlSessions.get().closeUis();
  },
  start(mctx) {
    setConnectStringParser((url) => parseOracleUrl(url).connectString);
    setDataHooks({
      hasPending: (id) => sqlSessions.ready && sqlSessions.get().ui.status(id).pending,
      closeSessions: (id, why) => {
        clearSchemaCache(id);
        if (!sqlSessions.ready) return;
        const sessions = sqlSessions.get();
        void (why === "deleted" ? sessions.drop(id) : sessions.closeIdle(id)).catch(() => {});
      },
    });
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
