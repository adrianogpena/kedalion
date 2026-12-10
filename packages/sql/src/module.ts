import { AppError } from "@kedalion/contract";
import { defineModule } from "@kedalion/core";
import { connectStringFor, sqlSessions } from "./host";
import { SessionManager, storeCreds } from "./sessions";
import { sqlTools } from "./tools";

export const sqlModule = defineModule({
  id: "sql",
  tools: sqlTools,
  start(mctx) {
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
