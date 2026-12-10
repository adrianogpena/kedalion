import type { MainToWorker, WorkerToMain } from "../types";

export interface WorkerLike {
  postMessage(msg: MainToWorker): void;
  onmessage: ((ev: { data: WorkerToMain }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  terminate(): void;
}

export interface Indexer {
  start(init: Extract<MainToWorker, { type: "init" }>): void;
  post(msg: MainToWorker): void;
  onMessage(cb: (msg: WorkerToMain) => void): () => void;
  /** True after 3 failures within 60 s (stays down until restart of the app). */
  down(): boolean;
  stop(): Promise<void>;
}

export const MAX_FAILURES = 3;
export const FAILURE_WINDOW_MS = 60_000;

const defaultWorker = (): WorkerLike => new Worker(new URL("./worker", import.meta.url)) as unknown as WorkerLike;

export function createIndexer(deps: { makeWorker?: () => WorkerLike; now?: () => number; onDown?: () => void }): Indexer {
  const makeWorker = deps.makeWorker ?? defaultWorker;
  const now = deps.now ?? Date.now;
  const listeners = new Set<(msg: WorkerToMain) => void>();
  let worker: WorkerLike | null = null;
  let init: Extract<MainToWorker, { type: "init" }> | null = null;
  let snapshot: Extract<MainToWorker, { type: "snapshot" }> | null = null;
  let failures: number[] = [];
  let isDown = false;
  let stopped = false;

  const spawn = () => {
    const w = makeWorker();
    worker = w;
    w.onmessage = (ev) => {
      if (worker !== w) return;
      for (const cb of [...listeners]) cb(ev.data);
    };
    w.onerror = () => {
      if (worker === w) fail(w);
    };
    if (init) w.postMessage(init);
    if (snapshot) w.postMessage(snapshot);
  };

  const fail = (w: WorkerLike) => {
    try {
      w.terminate();
    } catch {
      // already gone
    }
    worker = null;
    if (stopped) return;
    const t = now();
    failures = failures.filter((f) => t - f < FAILURE_WINDOW_MS);
    failures.push(t);
    if (failures.length >= MAX_FAILURES) {
      isDown = true;
      deps.onDown?.();
      return;
    }
    spawn();
  };

  return {
    start(i) {
      init = i;
      stopped = false;
      if (isDown) return;
      worker?.terminate();
      spawn();
    },
    post(msg) {
      if (isDown || !worker) return;
      if (msg.type === "snapshot") snapshot = msg;
      worker.postMessage(msg);
    },
    onMessage(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    down: () => isDown,
    async stop() {
      stopped = true;
      const w = worker;
      worker = null;
      if (!w) return;
      try {
        w.postMessage({ type: "stop" });
      } catch {
        // already gone
      }
      w.terminate();
    },
  };
}
