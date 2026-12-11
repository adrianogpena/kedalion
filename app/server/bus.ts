// g4: the one topic bus: pages subscribe over the control socket, modules listen server-side with `on`.
import { coreTopics, type TopicDef } from "@kedalion/contract";
import { createTopicBus, type Unsubscribe } from "@kedalion/core";
import type { AppBus } from "./types";

export interface AppBusOptions {
  topics: TopicDef[];
  /** Sent first on a subscription (see core `TopicBusOptions.initial`). */
  initial?: Record<string, (id?: string) => unknown>;
  watch?(name: string, count: number): void;
  log?: { error(message: string): void };
}

/** The registry topics plus the core ones that are missing (by name). */
export function appTopics(registryTopics: TopicDef[]): TopicDef[] {
  const names = new Set(registryTopics.map((t) => t.name));
  return [...registryTopics, ...coreTopics.filter((t) => !names.has(t.name))];
}

export function createAppBus(opts: AppBusOptions): AppBus {
  const inner = createTopicBus({
    topics: opts.topics,
    ...(opts.initial ? { initial: opts.initial } : {}),
    ...(opts.watch ? { watch: opts.watch } : {}),
    ...(opts.log ? { log: opts.log } : {}),
  });
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  return {
    publish(name, data) {
      inner.publish(name, data);
      const set = listeners.get(name);
      if (!set) return;
      for (const cb of [...set]) {
        try {
          cb(data);
        } catch (e) {
          opts.log?.error(`topic listener failed for ${name}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    },
    subscriberCount: (name) => inner.subscriberCount(name),
    on(name, cb): Unsubscribe {
      let set = listeners.get(name);
      if (!set) listeners.set(name, (set = new Set()));
      set.add(cb);
      return () => {
        set.delete(cb);
        if (set.size === 0 && listeners.get(name) === set) listeners.delete(name);
      };
    },
    connect: (send) => inner.connect(send),
  };
}
