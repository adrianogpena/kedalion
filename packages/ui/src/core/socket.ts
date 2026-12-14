import { connection, timing, type ConnectionState } from "./internal";
import { rpc, type RouteShape } from "./rpc";
import type { Signal } from "./signal";

type TicketDef = RouteShape & { id: "socket.ticket" } & {
  input: { _zod: { input: Record<string, never> } };
  output: { _zod: { output: { ticket: string } } };
};

export { connection };
export type { ConnectionState };
export type ConnectionSignal = Signal<ConnectionState>;

function popoutFromHash(): string | undefined {
  const hash = globalThis.location?.hash ?? "";
  const m = /^#\/popout\/([^/?]+)/.exec(hash);
  return m?.[1] ? decodeURIComponent(m[1]) : undefined;
}

export const pageId: string = crypto.randomUUID();
export const popout: string | undefined = popoutFromHash();

/** Asks about drafts: a page with no handler has none, so it answers without a value. */
const DRAFT_ASKS = new Set(["ui.dirty", "ui.flush", "ui.save"]);
const listeners = new Map<string, Set<(data: unknown) => void>>();
const asks = new Map<string, (body: Record<string, unknown>) => Promise<unknown>>();

let ws: WebSocket | undefined;
let isOpen = false;
let started = false;
let generation = 0;
let attempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let lostTimer: ReturnType<typeof setTimeout> | undefined;

function topicNames(): string[] {
  return [...new Set([...listeners.keys(), ...asks.keys()])];
}

function sendRaw(msg: unknown): void {
  if (ws && isOpen) ws.send(JSON.stringify(msg));
}

function clearTimers(): void {
  if (retryTimer !== undefined) clearTimeout(retryTimer);
  if (lostTimer !== undefined) clearTimeout(lostTimer);
  retryTimer = undefined;
  lostTimer = undefined;
}

function halted(): boolean {
  const s = connection.get();
  return s === "ended" || s === "stopped";
}

function down(): void {
  if (halted() || !started) return;
  if (connection.get() === "open") connection.set("connecting");
  if (lostTimer === undefined && connection.get() !== "lost") {
    lostTimer = setTimeout(() => {
      lostTimer = undefined;
      if (!halted() && connection.get() !== "open") connection.set("lost");
    }, timing.lostAfterMs);
  }
  const delay = Math.min(timing.backoffStartMs * 2 ** attempt, timing.backoffMaxMs);
  attempt++;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    void open();
  }, delay);
}

function socketUrl(ticket: string): string {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.host}/api/socket?t=${encodeURIComponent(ticket)}`;
}

function onMessage(raw: unknown): void {
  let msg: { topic?: unknown; data?: unknown; error?: unknown };
  try {
    msg = JSON.parse(String(raw));
  } catch {
    return;
  }
  if (typeof msg.topic !== "string") return;
  if (msg.error !== undefined) {
    console.warn(`Topic ${msg.topic}: ${String(msg.error)}`);
    return;
  }
  const ask = asks.get(msg.topic);
  if (ask) {
    const body = (typeof msg.data === "object" && msg.data !== null ? msg.data : {}) as Record<string, unknown>;
    const id = body.id;
    void Promise.resolve()
      .then(() => ask(body))
      .then(
        (value) => sendRaw({ op: "reply", id, value }),
        () => sendRaw({ op: "reply", id }),
      );
    return;
  }
  const id = DRAFT_ASKS.has(msg.topic) ? (msg.data as { id?: unknown } | null | undefined)?.id : undefined;
  if (id !== undefined) {
    sendRaw({ op: "reply", id });
    return;
  }
  for (const fn of [...(listeners.get(msg.topic) ?? [])]) fn(msg.data);
}

async function open(): Promise<void> {
  if (!started || halted()) return;
  const gen = ++generation;
  let ticket: string;
  try {
    ticket = (await rpc<TicketDef>("socket.ticket", {})).ticket;
  } catch {
    if (gen === generation) down();
    return;
  }
  if (gen !== generation || !started || halted()) return;
  const sock = new WebSocket(socketUrl(ticket));
  ws = sock;
  sock.onopen = () => {
    if (ws !== sock) return;
    isOpen = true;
    attempt = 0;
    if (lostTimer !== undefined) clearTimeout(lostTimer);
    lostTimer = undefined;
    sendRaw({ op: "hello", page: pageId, ...(popout ? { popout } : {}) });
    for (const topic of topicNames()) sendRaw({ op: "sub", topic });
    connection.set("open");
  };
  sock.onmessage = (ev) => {
    if (ws === sock) onMessage((ev as MessageEvent).data);
  };
  sock.onclose = (ev) => {
    if (ws !== sock) return;
    ws = undefined;
    isOpen = false;
    const e = ev as CloseEvent;
    if (e.code === 1000 && e.reason === "replaced") {
      started = false;
      clearTimers();
      connection.set("stopped");
      return;
    }
    down();
  };
}

/** Opens the control socket and keeps it open; calling it again does nothing. */
export function connect(): void {
  if (started) return;
  started = true;
  attempt = 0;
  if (connection.get() === "stopped") connection.set("connecting");
  void open();
}

/** Closes the socket and stops retrying (`connection` becomes "stopped"). */
export function disconnect(): void {
  started = false;
  generation++;
  clearTimers();
  const sock = ws;
  ws = undefined;
  isOpen = false;
  if (connection.get() !== "ended") connection.set("stopped");
  sock?.close();
}

connection.subscribe((state) => {
  if (state !== "ended") return;
  generation++;
  clearTimers();
  const sock = ws;
  ws = undefined;
  isOpen = false;
  sock?.close();
});

function subscribeTopic(name: string): void {
  sendRaw({ op: "sub", topic: name });
}

export function onTopic(name: string, fn: (data: unknown) => void): () => void {
  let set = listeners.get(name);
  if (!set) {
    set = new Set();
    listeners.set(name, set);
    if (!asks.has(name)) subscribeTopic(name);
  }
  set.add(fn);
  return () => {
    const s = listeners.get(name);
    if (!s || !s.delete(fn) || s.size > 0) return;
    listeners.delete(name);
    if (!asks.has(name)) sendRaw({ op: "unsub", topic: name });
  };
}

/** Answers server questions on `topic`: the result of `fn` goes back as `{op:"reply",id,value}`. */
export function onAsk(topic: string, fn: (body: Record<string, unknown>) => Promise<unknown>): () => void {
  if (!asks.has(topic) && !listeners.has(topic)) subscribeTopic(topic);
  asks.set(topic, fn);
  return () => {
    if (asks.get(topic) !== fn) return;
    asks.delete(topic);
    if (!listeners.has(topic)) sendRaw({ op: "unsub", topic });
  };
}
