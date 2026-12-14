import type { TopicDef } from "@kedalion/contract";

/**
 * Control-socket framing (JSON text frames).
 * Client to server: `{op:"sub", topic}` | `{op:"unsub", topic}` (full topic name).
 * Server to client: `{topic, data}`, or `{topic, error:"unknownTopic"}` for a refused subscription.
 */
export type ClientMessage = { op: "sub" | "unsub"; topic: string };
export type ServerMessage = { topic: string; data: unknown } | { topic: string; error: string };

export const TOAST_LOG_LIMIT = 200;

export function parseClientMessage(raw: string): ClientMessage | undefined {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (v === null || typeof v !== "object") return undefined;
  const { op, topic } = v as Record<string, unknown>;
  if ((op !== "sub" && op !== "unsub") || typeof topic !== "string" || topic === "") return undefined;
  return { op, topic };
}

export interface TopicBusOptions {
  topics: TopicDef[];
  /**
   * Sent as the first message of a subscription (before any published one), when it returns a value.
   * `toast` sends the current log (newest first, up to 200) as one list message.
   * A promise is awaited; its value is dropped when the subscription ended meanwhile.
   */
  initial?: Record<string, (id?: string) => unknown>;
  log?: { error(message: string): void };
  /** Called with the full topic name and the new subscriber count each time a subscription is added or dropped. */
  watch?(name: string, count: number): void;
}

export interface Connection {
  /** Handles one raw text frame from the client. */
  message(raw: string): void;
  subscriptions(): string[];
  /** Drops every subscription of this socket. */
  close(): void;
}

export interface TopicBus {
  publish(name: string, data: unknown): void;
  /** `send` gets one JSON text frame. */
  connect(send: (frame: string) => void): Connection;
  subscriberCount(name: string): number;
}

/** The toast log as sent on subscribe: newest first, capped. */
export function toastInitial(log: () => unknown[]): () => unknown {
  return () => log().slice(0, TOAST_LOG_LIMIT);
}

export function createTopicBus(opts: TopicBusOptions): TopicBus {
  const exact = new Map<string, TopicDef>();
  const params = new Map<string, TopicDef>();
  for (const t of opts.topics) {
    const map = t.param ? params : exact;
    if (exact.has(t.name) || params.has(t.name)) throw new Error(`Duplicate topic: ${t.name}`);
    map.set(t.name, t);
  }
  const subs = new Map<string, Set<(frame: string) => void>>();

  // A parametrised name is `<topic>.<id>`; the longest declared prefix wins.
  const resolve = (name: string): { def: TopicDef; id?: string } | undefined => {
    const e = exact.get(name);
    if (e) return { def: e };
    let best: { def: TopicDef; id: string } | undefined;
    for (const [base, def] of params) {
      if (name.startsWith(`${base}.`) && name.length > base.length + 1 && (!best || base.length > best.def.name.length)) {
        best = { def, id: name.slice(base.length + 1) };
      }
    }
    return best;
  };

  const frame = (m: ServerMessage) => JSON.stringify(m);
  const watch = (name: string) => {
    try {
      opts.watch?.(name, subs.get(name)?.size ?? 0);
    } catch (e) {
      opts.log?.error(`topic watch failed for ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return {
    publish(name, data) {
      const set = subs.get(name);
      if (!set) return;
      const before = set.size;
      const f = frame({ topic: name, data });
      for (const send of [...set]) {
        try {
          send(f);
        } catch (e) {
          opts.log?.error(`topic send failed for ${name}: ${e instanceof Error ? e.message : String(e)}`);
          set.delete(send);
        }
      }
      if (set.size === 0) subs.delete(name);
      if (set.size !== before) watch(name);
    },
    subscriberCount: (name) => subs.get(name)?.size ?? 0,
    connect(send) {
      const mine = new Set<string>();
      const drop = (name: string) => {
        mine.delete(name);
        const set = subs.get(name);
        if (!set) return;
        set.delete(send);
        if (set.size === 0) subs.delete(name);
        watch(name);
      };
      return {
        message(raw) {
          const m = parseClientMessage(raw);
          if (!m) return;
          if (m.op === "unsub") {
            drop(m.topic);
            return;
          }
          const r = resolve(m.topic);
          if (!r) {
            send(frame({ topic: m.topic, error: "unknownTopic" }));
            return;
          }
          if (mine.has(m.topic)) return;
          mine.add(m.topic);
          let set = subs.get(m.topic);
          if (!set) subs.set(m.topic, (set = new Set()));
          set.add(send);
          watch(m.topic);
          const deliver = (data: unknown) => {
            if (data !== undefined && mine.has(m.topic)) send(frame({ topic: m.topic, data }));
          };
          const first = opts.initial?.[r.def.name]?.(r.id);
          if (first instanceof Promise) {
            void first.then(deliver).catch((e) => opts.log?.error(`topic initial failed for ${m.topic}: ${e instanceof Error ? e.message : String(e)}`));
          } else deliver(first);
        },
        subscriptions: () => [...mine],
        close() {
          for (const name of [...mine]) drop(name);
        },
      };
    },
  };
}
