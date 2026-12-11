import { defineModule } from "@kedalion/core";
import { createHost } from "./host";
import { endpointsOf, fxDeps, fxSource } from "./fx";
import { collectorRoutes, collectorsHost, collectorStateTopic, collectorTopic } from "./routes";
import { createSubscribe } from "./subscribe";
import type { Source } from "./source";

const isSource = (v: unknown): v is Source =>
  v !== null && typeof v === "object" && typeof (v as Source).id === "string" && typeof (v as Source).fetch === "function";

/** The server-side source host: polls a source while it has a subscriber and pushes on `collector.<sourceKey>`. */
export const collectorsModule = defineModule({
  id: "collectors",
  routes: collectorRoutes,
  topics: [collectorTopic, collectorStateTopic],
  sources: [fxSource],
  start(mctx) {
    const host = createHost({
      db: mctx.db,
      publish: mctx.topics.publish,
      log: { warn: (m) => mctx.log.warn(m) },
    });
    const seen = new Set<unknown>();
    for (const m of mctx.registry.modules) {
      for (const s of m.sources) {
        if (seen.has(s) || !isSource(s)) continue;
        seen.add(s);
        host.addSource(s);
      }
    }
    if (!host.hasSource(fxSource.id)) host.addSource(fxSource);
    fxDeps.db = mctx.db;
    fxDeps.endpoints = () => endpointsOf(mctx.config.get());
    fxDeps.secret = async (ref) => {
      const v = await mctx.vault.get(ref);
      return typeof v === "string" && v !== "" ? v : undefined;
    };
    collectorsHost.set(host);
    mctx.fill({ subscribe: createSubscribe(host) });
  },
  onQuit() {
    if (collectorsHost.ready) collectorsHost.get().stop();
  },
});
