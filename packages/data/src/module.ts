/// <reference path="../../sql/src/oracledb.d.ts" />
import { topic } from "@kedalion/contract";
import { defineModule } from "@kedalion/core";
import { httpHost, httpRoutes } from "@kedalion/http";
import { MCP_SERVERS } from "@kedalion/mcp/config";
import { setCallerResolver } from "@kedalion/mcp/context";
import { setInstructions } from "@kedalion/mcp/status";
import { clearSchemaCache, pendingTransactionText, setConnectStringParser, sqlRoutes, sqlSessions } from "@kedalion/sql";
import { z } from "zod";
import { createCallerResolver } from "./caller";
import { dataMigration1 } from "./migrations";
import { dataDeps, dataRoutes } from "./routes";
import { dataSettings } from "./settings";
import { dataInstructions } from "./instructions";
import { dataTools } from "./tools";
import { setDataHooks } from "./hooks";
import { parseOracleUrl } from "./oracle-url";
import { createDataStore } from "./store";

export const environmentChangedTopic = topic("environment.changed", z.strictObject({ id: z.string() }));

/**
 * The `data` feature module: the `data.*` routes (`data.http.*` from the http package, `data.sql.*` from sql), the
 * `data_sources` and `data_recent` tools and the `kedalion-data` instructions text.
 */
export const dataModule = defineModule({
  id: "data",
  migrations: [dataMigration1],
  routes: [...dataRoutes, ...sqlRoutes, ...httpRoutes],
  tools: dataTools,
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
    httpHost.set({ ctx: mctx.ctx });
    setInstructions(MCP_SERVERS.data, (projectId) => dataInstructions(store, projectId));
    setCallerResolver(
      createCallerResolver({
        launches: () => mctx.ctx.stores.launches,
        projects: () => mctx.db.all<{ id: string; path: string }>("select id, path from projects"),
      }),
    );
  },
});
