import type { SubscribeFn } from "@kedalion/core";
import type { Host } from "./host";
import { parseTopic } from "./key";

/**
 * `ctx.subscribe` over the host. Topic forms: `<id>:*` (every registered config, no polling of its own),
 * `<id>:-` (no config), `<id>:<16 hex>` (a registered config key) and `<id>:{json}` (cleaned, hashed and registered).
 * The listener gets the cached value at once, then every push.
 */
export function createSubscribe(host: Host): SubscribeFn {
  return (topic, listener) => {
    const form = parseTopic(topic);
    switch (form.kind) {
      case "aggregate":
        return host.subscribeAggregate(form.source, listener);
      case "none":
        return host.subscribe(host.register(form.source), listener);
      case "hash":
        return host.subscribe(form.key, listener);
      case "json":
        return host.subscribe(host.register(form.source, form.config), listener);
    }
  };
}
