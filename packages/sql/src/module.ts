import { AppError } from "@kedalion/contract";
import { defineModule } from "@kedalion/core";
import { connectStringFor, sqlRouteDeps, sqlSessions } from "./host";
import { SessionManager, storeCreds } from "./sessions";
import { sqlTools } from "./tools";

export const sqlModule = defineModule({
  id: "sql",
  tools: sqlTools,
  start(mctx) {
    sqlRouteDeps.set({
      store: () => mctx.ctx.stores.data,
      maxRows: () => {
        const v = (mctx.config.get() as { data?: { sql?: { maxRows?: unknown } } }).data?.sql?.maxRows;
        return typeof v === "number" && v >= 1 ? Math.min(v, 100_000) : 1000;
      },
      warn: (m) => mctx.log.warn(m),
    });
    sqlSessions.set(
      new SessionManager({
        creds: (id) => {
          const data = mctx.ctx.stores.data;
          if (!data) throw new AppError("internal", "not_ready", "The data module is not ready.");
          return storeCreds(data, connectStringFor)(id);
        },
      }),
    );
  },
  async onQuit() {
    if (sqlSessions.ready) await sqlSessions.get().closeAll();
  },
});
