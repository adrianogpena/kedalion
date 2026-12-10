import type { CdpClient } from "./client";

export interface SessionNode {
  /** Session id. */
  id: string;
  /** Session id of the page (or frame) this session belongs to; unset for a top-level target. */
  parent?: string;
  /** Target type: page, iframe, worker, ... */
  kind: string;
  label: string;
  targetId?: string;
}

export interface SessionManager {
  /** Turns on auto-attach for the browser and discovery of targets; once. */
  start(): Promise<void>;
  tree(): SessionNode[];
  /** Session of a page target: the auto-attached one when there is one, else an explicit attach. */
  attach(targetId: string): Promise<string>;
  /** Refcounted: the first call sends `<domain>.enable` (with `params`), later calls share it. */
  enable(sessionId: string, domain: string, params?: object): Promise<void>;
  /** The last release sends `<domain>.disable`. */
  release(sessionId: string, domain: string): Promise<void>;
  on(event: "attached" | "detached", cb: (node: SessionNode) => void): () => void;
}

export interface SessionManagerOptions {
  /** How long a frame or worker target may go without a child session before it is attached explicitly. Default 1000. */
  fallbackMs?: number;
}

const AUTO_ATTACH = { autoAttach: true, flatten: true, waitForDebuggerOnStart: false };

const labelOf = (info: any) => `${info?.type ?? "target"} ${info?.url ?? ""}`.trim();

export function createSessionManager(client: CdpClient, opts: SessionManagerOptions = {}): SessionManager {
  const fallbackMs = opts.fallbackMs ?? 1000;
  const nodes = new Map<string, SessionNode>();
  const counts = new Map<string, { count: number; ready: Promise<void> }>();
  const handlers = { attached: new Set<(n: SessionNode) => void>(), detached: new Set<(n: SessionNode) => void>() };
  const explicit = new Map<string, Promise<string>>();
  let started: Promise<void> | undefined;

  const quiet = (method: string, params: object, sessionId?: string) => client.send(method, params, sessionId).catch(() => undefined);
  const emit = (event: "attached" | "detached", node: SessionNode) => {
    for (const cb of [...handlers[event]]) cb(node);
  };
  const byTarget = (targetId: string) => [...nodes.values()].find((n) => n.targetId === targetId);

  /** Returns the session id that now stands for the target (a duplicate session of a page is detached). */
  const register = (sessionId: string, parent: string | undefined, info: any, waiting = false): string => {
    if (nodes.has(sessionId)) return sessionId;
    const targetId: string | undefined = info?.targetId;
    if (targetId) {
      const existing = byTarget(targetId);
      if (existing && existing.id !== sessionId && !parent && !existing.parent) {
        void quiet("Target.detachFromTarget", { sessionId });
        return existing.id;
      }
    }
    const node: SessionNode = { id: sessionId, kind: info?.type ?? "target", label: labelOf(info), ...(parent ? { parent } : {}), ...(targetId ? { targetId } : {}) };
    nodes.set(sessionId, node);
    emit("attached", node);
    void quiet("Target.setAutoAttach", AUTO_ATTACH, sessionId);
    if (waiting) void quiet("Runtime.runIfWaitingForDebugger", {}, sessionId);
    return sessionId;
  };

  const drop = (sessionId: string) => {
    const node = nodes.get(sessionId);
    if (!node) return;
    for (const child of [...nodes.values()]) if (child.parent === sessionId) drop(child.id);
    nodes.delete(sessionId);
    for (const key of [...counts.keys()]) if (key.startsWith(`${sessionId}|`)) counts.delete(key);
    emit("detached", node);
  };

  client.on("Target.attachedToTarget", (p, sid) => {
    const id: string | undefined = p?.sessionId;
    if (!id) return;
    if (sid && !nodes.has(sid)) return;
    register(id, sid, p.targetInfo, !!p.waitingForDebugger);
  });
  client.on("Target.detachedFromTarget", (p) => {
    if (p?.sessionId) drop(p.sessionId);
  });
  client.on("Target.targetInfoChanged", (p) => {
    const info = p?.targetInfo;
    const node = info?.targetId ? byTarget(info.targetId) : undefined;
    if (node) node.label = labelOf(info);
  });
  client.on("Target.targetCreated", (p) => {
    const info = p?.targetInfo;
    if (!info || (info.type !== "iframe" && info.type !== "worker")) return;
    const opener: string | undefined = info.openerId ?? info.parentFrameId;
    if (!opener) return;
    setTimeout(() => {
      const page = byTarget(opener);
      if (!page || page.kind !== "page" || byTarget(info.targetId)) return;
      client
        .send("Target.attachToTarget", { targetId: info.targetId, flatten: true })
        .then((r) => {
          if (r?.sessionId && nodes.has(page.id)) register(r.sessionId, page.id, info);
        })
        .catch(() => undefined);
    }, fallbackMs);
  });

  const manager: SessionManager = {
    start() {
      started ??= (async () => {
        void quiet("Target.setAutoAttach", AUTO_ATTACH);
        await client.send("Target.setDiscoverTargets", { discover: true });
      })();
      return started;
    },
    tree: () => [...nodes.values()].map((n) => ({ ...n })),
    attach(targetId) {
      const known = byTarget(targetId);
      if (known) return Promise.resolve(known.id);
      let p = explicit.get(targetId);
      if (!p) {
        p = (async () => {
          try {
            const { sessionId } = await client.send("Target.attachToTarget", { targetId, flatten: true });
            return register(sessionId, undefined, { targetId, type: "page" });
          } finally {
            explicit.delete(targetId);
          }
        })();
        explicit.set(targetId, p);
      }
      return p;
    },
    enable(sessionId, domain, params) {
      const key = `${sessionId}|${domain}`;
      const entry = counts.get(key);
      if (entry) {
        entry.count++;
        return entry.ready;
      }
      const created = { count: 1, ready: Promise.resolve() };
      created.ready = client.send(`${domain}.enable`, params ?? {}, sessionId).then(
        () => undefined,
        (e) => {
          if (counts.get(key) === created) counts.delete(key);
          throw e;
        },
      );
      counts.set(key, created);
      return created.ready;
    },
    async release(sessionId, domain) {
      const key = `${sessionId}|${domain}`;
      const entry = counts.get(key);
      if (!entry) return;
      if (--entry.count > 0) return;
      counts.delete(key);
      await quiet(`${domain}.disable`, {}, sessionId);
    },
    on(event, cb) {
      handlers[event].add(cb);
      return () => {
        handlers[event].delete(cb);
      };
    },
  };
  return manager;
}
