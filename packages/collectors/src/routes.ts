import { route, topic } from "@kedalion/contract";
import { late, type RouteImpl } from "@kedalion/core";
import { z } from "zod";
import type { Host } from "./host";

export const collectorTopic = topic("collector", z.unknown(), { param: true });

export const collectorStateSchema = z.union([
  z.strictObject({ ok: z.literal(true), fetchedAt: z.number() }),
  z.strictObject({
    ok: z.literal(false),
    error: z.strictObject({ code: z.string(), message: z.string() }),
    fetchedAt: z.number().nullable(),
  }),
]);

/** `collectorState.<key>`: the outcome of the last ended fetch of a key. */
export const collectorStateTopic = topic("collectorState", collectorStateSchema, { param: true });

/** Set by `start`; routes and the topic bus hooks read it. */
export const collectorsHost = late<Host>("collectors");

export const registerRoute = route({
  id: "collectors.register",
  input: z.strictObject({ source: z.string().min(1).max(100), config: z.unknown().optional() }),
  output: z.strictObject({ key: z.string() }),
});
export const refreshRoute = route({
  id: "collectors.refresh",
  input: z.strictObject({ key: z.string().min(1).max(200) }),
  output: z.strictObject({ ok: z.literal(true) }),
});

export const collectorRoutes: RouteImpl[] = [
  { def: registerRoute, handler: (i: { source: string; config?: unknown }) => ({ key: collectorsHost.get().register(i.source, i.config) }) },
  {
    def: refreshRoute,
    handler: async (i: { key: string }) => {
      await collectorsHost.get().refresh(i.key);
      return { ok: true as const };
    },
  },
];

const PREFIX = `${collectorTopic.name}.`;

/** `TopicBusOptions.watch` for the topic bus: counts page subscribers of `collector.<key>`. */
export function collectorWatch(name: string, count: number): void {
  if (name.startsWith(PREFIX) && collectorsHost.ready) collectorsHost.get().setPages(name.slice(PREFIX.length), count);
}

/** `TopicBusOptions.initial["collector"]`: the cached data of a key, sent first on subscribe. */
export function collectorInitial(id?: string): unknown {
  return id !== undefined && collectorsHost.ready ? collectorsHost.get().initial(id) : undefined;
}

/** `TopicBusOptions.initial["collectorState"]`: the last state of a key, sent first on subscribe. */
export function collectorStateInitial(id?: string): unknown {
  return id !== undefined && collectorsHost.ready ? collectorsHost.get().state(id) : undefined;
}

/** `requestRefresh(sourceId)`: every subscribed key of the source refetches now. */
export const requestRefresh = (sourceId: string): Promise<void> => (collectorsHost.ready ? collectorsHost.get().requestRefresh(sourceId) : Promise.resolve());

/** After resume from sleep: backoff dropped, every subscribed source refetched once. */
export const resume = (): Promise<void> => (collectorsHost.ready ? collectorsHost.get().resume() : Promise.resolve());
