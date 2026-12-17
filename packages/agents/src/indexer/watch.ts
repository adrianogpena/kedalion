import { existsSync, watch as fsWatch } from "node:fs";

/** R2 of P2a: a watcher batch of more than BURST_EVENTS events gets one extra reconcile BURST_RECONCILE_MS later. */
export const BURST_EVENTS = 1000;
export const BURST_RECONCILE_MS = 2000;
export const DEBOUNCE_MS = 300;
export const RECONCILE_MS = 60_000;

export interface IndexWatch {
  stop(): void;
}

export interface IndexWatchDeps {
  dirs(): string[];
  /** Folders whose events fire `spool` instead of `change`. */
  spoolDirs?(): string[];
  onTrigger(kind: "change" | "reconcile" | "spool"): void;
  watch?: (dir: string, cb: (events: number) => void) => () => void;
  setTimer?: (fn: () => void, ms: number) => () => void;
}

const defaultWatch = (dir: string, cb: (events: number) => void): (() => void) => {
  const w = fsWatch(dir, { recursive: true }, () => cb(1));
  w.on("error", () => {});
  return () => w.close();
};

const defaultTimer = (fn: () => void, ms: number): (() => void) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

/**
 * Recursive watchers on `dirs()` (re-read at every reconcile, so a folder that appears later is picked up): events of a 300 ms window
 * fire one `change` (one `spool` for events of `spoolDirs()`); a window of more than BURST_EVENTS events also schedules one `reconcile` BURST_RECONCILE_MS later; every 60 s a `reconcile`.
 */
export function createIndexWatch(deps: IndexWatchDeps): IndexWatch {
  const watch = deps.watch ?? defaultWatch;
  const setTimer = deps.setTimer ?? defaultTimer;
  const watched = new Map<string, () => void>();
  let stopped = false;
  let pending = 0;
  let cancelDebounce: (() => void) | null = null;
  let cancelSpool: (() => void) | null = null;
  let cancelBurst: (() => void) | null = null;
  let cancelReconcile: (() => void) | null = null;

  const attach = () => {
    const spoolDirs = deps.spoolDirs?.() ?? [];
    for (const dir of [...deps.dirs(), ...spoolDirs]) {
      if (watched.has(dir)) continue;
      if (!deps.watch && !existsSync(dir)) continue;
      try {
        watched.set(dir, watch(dir, spoolDirs.includes(dir) ? onSpool : onEvents));
      } catch {
        // retried at the next reconcile
      }
    }
  };

  const flush = () => {
    cancelDebounce = null;
    const count = pending;
    pending = 0;
    if (stopped || count === 0) return;
    deps.onTrigger("change");
    if (count > BURST_EVENTS && !cancelBurst) {
      cancelBurst = setTimer(() => {
        cancelBurst = null;
        if (!stopped) deps.onTrigger("reconcile");
      }, BURST_RECONCILE_MS);
    }
  };

  function onEvents(n: number) {
    if (stopped) return;
    pending += n;
    if (!cancelDebounce) cancelDebounce = setTimer(flush, DEBOUNCE_MS);
  }

  function onSpool() {
    if (stopped || cancelSpool) return;
    cancelSpool = setTimer(() => {
      cancelSpool = null;
      if (!stopped) deps.onTrigger("spool");
    }, DEBOUNCE_MS);
  }

  const reconcile = () => {
    cancelReconcile = null;
    if (stopped) return;
    attach();
    deps.onTrigger("reconcile");
    cancelReconcile = setTimer(reconcile, RECONCILE_MS);
  };

  attach();
  cancelReconcile = setTimer(reconcile, RECONCILE_MS);

  return {
    stop() {
      stopped = true;
      cancelDebounce?.();
      cancelSpool?.();
      cancelBurst?.();
      cancelReconcile?.();
      for (const close of watched.values()) {
        try {
          close();
        } catch {
          // already closed
        }
      }
      watched.clear();
    },
  };
}

/** One run at a time; requests that arrive meanwhile fold into one more run (their requests merged by `merge`). */
export function createFoldedRunner<R>(run: (req: R) => Promise<void>, merge: (a: R, b: R) => R): { request(req: R): void; idle(): Promise<void> } {
  let current: Promise<void> | null = null;
  let queued: { req: R } | null = null;
  const loop = async (first: R) => {
    let req: R | undefined = first;
    while (req !== undefined) {
      try {
        await run(req);
      } catch {
        // run reports its own errors
      }
      req = queued?.req;
      queued = null;
    }
    current = null;
  };
  return {
    request(req) {
      if (current) queued = { req: queued ? merge(queued.req, req) : req };
      else current = loop(req);
    },
    async idle() {
      while (current) await current;
    },
  };
}
