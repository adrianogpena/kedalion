import { defineModule } from "@kedalion/core";
import { httpHost } from "./routes";
import { httpTools } from "./tools";

/** Owns `rest_send` and `rest_body`; the `data.http.*` routes belong to the `data` module (`httpRoutes`). */
export const httpModule = defineModule({
  id: "http",
  tools: httpTools,
  start(mctx) {
    httpHost.set({ ctx: mctx.ctx });
  },
});
