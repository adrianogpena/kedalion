// OS logoff/shutdown. Shipped source: WM_QUERYENDSESSION / WM_ENDSESSION on the window Worker (win/end-of-session.ts).
// Alternative: the console control handler (win/console-ctrl.ts). Switching is this one constant (S1 decision, g20/R4).
// macOS has no such event: SIGTERM is a user close.

export type EndOfSessionSource = "window" | "console";

export const END_OF_SESSION_SOURCE: EndOfSessionSource = "window";

/** Windows waits about this long for a WM_QUERYENDSESSION answer before it shows "this app is preventing shutdown". */
export const QUERY_BUDGET_MS = 4000;

export interface EndOfSessionHandler {
  /** Resolves: the session may end. Rejects: veto. */
  query(): Promise<void>;
  /** The session is ending (`confirmed`) or was cancelled by another app (`false`). */
  end(confirmed: boolean): void | Promise<void>;
}

export interface EndOfSessionDispatcher {
  /** True = allow. A veto is false; no answer inside the budget counts as allow. */
  query(): Promise<boolean>;
  end(confirmed: boolean): Promise<void>;
}

export interface DispatcherDeps {
  budgetMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

/** Turns the handler into what a source needs: one query in flight at a time, a time budget, one confirmed end. */
export function createDispatcher(handler: EndOfSessionHandler, deps: DispatcherDeps = {}): EndOfSessionDispatcher {
  const budget = deps.budgetMs ?? QUERY_BUDGET_MS;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let inFlight: Promise<boolean> | undefined;
  let ended = false;
  return {
    query() {
      if (inFlight) return inFlight;
      const p = new Promise<boolean>((resolve) => {
        const timer = setTimer(() => resolve(true), budget);
        handler.query().then(
          () => resolve(true),
          () => resolve(false),
        ).finally(() => clearTimer(timer));
      });
      inFlight = p;
      void p.finally(() => {
        if (inFlight === p) inFlight = undefined;
      });
      return p;
    },
    async end(confirmed) {
      if (confirmed) {
        if (ended) return;
        ended = true;
      }
      await handler.end(confirmed);
    },
  };
}

/** A way to hear the OS: starts delivering to the dispatcher, returns a stop function. */
export interface ConsoleSourceStarter {
  (dispatcher: EndOfSessionDispatcher): () => void;
}

export interface StartedEndOfSession {
  dispatcher: EndOfSessionDispatcher;
  source: EndOfSessionSource;
  /** True when each window must forward its WM_QUERYENDSESSION/WM_ENDSESSION to `dispatcher`. */
  viaWindows: boolean;
  stop(): void;
}

export interface StartOptions extends DispatcherDeps {
  source?: EndOfSessionSource;
  platform?: NodeJS.Platform;
  /** Replaces the real console handler (tests). */
  console?: ConsoleSourceStarter;
}

/** Wires the handler to the active source. With "window", windows opened with `dispatcher` do the forwarding. */
export function startEndOfSession(handler: EndOfSessionHandler, opts: StartOptions = {}): StartedEndOfSession {
  const source = opts.source ?? END_OF_SESSION_SOURCE;
  const platform = opts.platform ?? process.platform;
  const dispatcher = createDispatcher(handler, opts);
  let stop = () => {};
  if (platform === "win32" && source === "console") {
    const start = opts.console ?? (require("./win/console-ctrl") as typeof import("./win/console-ctrl")).startConsoleCtrl;
    stop = start(dispatcher);
  }
  return { dispatcher, source, viaWindows: platform === "win32" && source === "window", stop };
}
