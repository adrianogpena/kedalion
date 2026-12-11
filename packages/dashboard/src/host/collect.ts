import type { Source } from "@kedalion/collectors";
import type { DashboardRuntime, DashboardSource } from "../types";
import { buildCtx, dropTokenOnAuth } from "./ctx";
import { cleanSourceConfig } from "./sources";

/** The sources with `fetch` as collector sources; `rt` is read at fetch time. */
export function toCollectorSources(sources: readonly DashboardSource[], rt: () => DashboardRuntime): Source<any, any>[] {
  const out: Source<any, any>[] = [];
  for (const s of sources) {
    const fetchData = s.fetch;
    if (!fetchData) continue;
    out.push({
      id: s.id,
      ...(s.ttl !== undefined ? { ttl: s.ttl } : {}),
      ...(s.minIntervalMs !== undefined ? { minIntervalMs: s.minIntervalMs } : {}),
      ...(s.unchangedBackoff !== undefined ? { unchangedBackoff: s.unchangedBackoff } : {}),
      clean: (raw) => cleanSourceConfig(s, raw),
      async fetch(config, fc) {
        const r = rt();
        const { ctx, bases } = buildCtx(r, fc.signal, {
          key: fc.key,
          manual: fc.manual,
          partial: (d) => fc.partial(d),
          hold: (ms) => fc.hold(ms),
          now: () => fc.now(),
          config,
        });
        return dropTokenOnAuth(r, bases, () => fetchData.call(s, config, ctx));
      },
    });
  }
  return out;
}
