import { AppError } from "@kedalion/contract";
import type { CdpClient, CdpError, CdpListener } from "./client";
import type { Transport } from "./transport";

export interface ConnectionOptions {
  /** Command timeout in ms; default 60,000. */
  timeoutMs?: number;
}

const cdpError = (code: number | string, message: string): CdpError => Object.assign(new Error(message), { code });

const seconds = (ms: number) => `${Math.round((ms / 1000) * 1000) / 1000} s`;

/** A CDP client over any transport: ids, session routing, events and the per-command timeout. */
export function createConnection(transport: Transport, opts: ConnectionOptions = {}): CdpClient {
  const defaultTimeout = opts.timeoutMs ?? 60_000;
  let nextId = 1;
  let closed = false;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const listeners = new Map<string, Set<CdpListener>>();
  const closeCbs: Array<() => void> = [];

  const failAll = () => {
    if (closed) return;
    closed = true;
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(cdpError("cdpClosed", "The connection closed"));
      pending.delete(id);
    }
    for (const cb of closeCbs) cb();
  };

  transport.onMessage((text) => {
    let msg: any;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(cdpError(msg.error.code, msg.error.message));
      else p.resolve(msg.result);
    } else if (typeof msg.method === "string") {
      for (const cb of [...(listeners.get(msg.method) ?? [])]) cb(msg.params, msg.sessionId);
    }
  });
  transport.onClose(failAll);

  const client: CdpClient = {
    send(method, params, sessionId, timeoutMs = defaultTimeout) {
      if (closed) return Promise.reject(cdpError("cdpClosed", "The connection closed"));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new AppError("internal", "timeout", `timeout: ${method} did not answer within ${seconds(timeoutMs)}`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        const payload: Record<string, unknown> = { id, method };
        if (params) payload.params = params;
        if (sessionId) payload.sessionId = sessionId;
        transport.send(JSON.stringify(payload));
      });
    },
    on(event, cb) {
      let set = listeners.get(event);
      if (!set) listeners.set(event, (set = new Set()));
      set.add(cb);
      return () => void set.delete(cb);
    },
    onClose(cb) {
      if (closed) cb();
      else closeCbs.push(cb);
    },
    session(sessionId) {
      return {
        send: (method, params) => client.send(method, params, sessionId),
        on: (event, cb) =>
          client.on(event, (params, sid) => {
            if (sid === sessionId) cb(params);
          }),
      };
    },
    close() {
      transport.close();
      failAll();
    },
  };
  return client;
}
