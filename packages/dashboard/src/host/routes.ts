import { route } from "@kedalion/contract";
import { collectorsHost } from "@kedalion/collectors";
import type { RouteImpl } from "@kedalion/core";
import { z } from "zod";
import type { DashboardRuntime, DashboardSource } from "../types";
import { buildCtx, dropTokenOnAuth } from "./ctx";
import { cleanSourceConfig } from "./sources";

const input = z.strictObject({ config: z.unknown().optional(), payload: z.unknown().optional() });
const refreshInput = z.strictObject({ config: z.unknown().optional() });

/** `dashboard.<source>.<action>`, streams, and `dashboard.<source>.refresh` for sources with `fetch`. */
export function sourceRoutes(sources: readonly DashboardSource[], rt: () => DashboardRuntime): RouteImpl[] {
  const routes: RouteImpl[] = [];
  for (const s of sources) {
    for (const [name, action] of Object.entries(s.actions ?? {})) {
      routes.push({
        def: route({ id: `dashboard.${s.id}.${name}`, input, output: z.unknown() }),
        async handler(i: z.infer<typeof input>, c) {
          const r = rt();
          const { ctx, bases } = buildCtx(r, c.signal);
          const value = await dropTokenOnAuth(r, bases, () => action(i.payload, cleanSourceConfig(s, i.config), ctx));
          if (s.fetch) {
            try {
              const host = collectorsHost.get();
              await host.refresh(host.register(s.id, i.config));
            } catch {
              // the cached snapshot is refreshed on its next fetch
            }
          }
          return value ?? null;
        },
      });
    }
    for (const [name, stream] of Object.entries(s.streams ?? {})) {
      routes.push({
        def: route({ id: `dashboard.${s.id}.${name}`, input, output: z.unknown(), stream: z.unknown() }),
        handler(i: z.infer<typeof input>, c) {
          const r = rt();
          const { ctx, bases } = buildCtx(r, c.signal);
          const source = stream(i.payload, cleanSourceConfig(s, i.config), ctx);
          return (async function* () {
            try {
              yield* source;
            } catch (err) {
              await dropTokenOnAuth(r, bases, () => Promise.reject(err)).catch(() => {});
              throw err;
            }
          })();
        },
      });
    }
    if (s.fetch) {
      routes.push({
        def: route({ id: `dashboard.${s.id}.refresh`, input: refreshInput, output: z.strictObject({ key: z.string() }) }),
        async handler(i: z.infer<typeof refreshInput>) {
          const host = collectorsHost.get();
          const key = host.register(s.id, i.config);
          await host.refresh(key);
          return { key };
        },
      });
    }
  }
  return routes;
}
