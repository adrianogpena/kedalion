import { signal, type Signal } from "../../../ui/src/core/signal";
import type { AgentsCtx } from "../ctx";
import type { SearchStatus } from "./filters";

export interface SearchState {
  status: SearchStatus;
  /** The needle the hits belong to. */
  needle: string;
  hits: ReadonlyMap<string, string>;
}

export const idleSearch = (): SearchState => ({ status: "idle", needle: "", hits: new Map() });

export interface SearchTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface SearchController {
  state: Signal<SearchState>;
  /** Debounced: runs the stream search for `needle` after the pause, aborting a running one. An empty needle resets. */
  run(needle: string): void;
  /** Aborts and resets. */
  cancel(): void;
  dispose(): void;
}

export const SEARCH_DEBOUNCE_MS = 250;

/** Full-text search over the `ctx.search` stream: one line per matching session, "searching" until the stream ends. */
export function createSearch(ctx: AgentsCtx, opts: { delay?: number; timers?: SearchTimers; onFail?(): void } = {}): SearchController {
  const delay = opts.delay ?? SEARCH_DEBOUNCE_MS;
  const timers: SearchTimers = opts.timers ?? { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
  const state = signal<SearchState>(idleSearch());
  let timer: unknown;
  let abort: AbortController | undefined;
  let alive = true;

  const stop = (): void => {
    if (timer !== undefined) timers.clear(timer);
    timer = undefined;
    abort?.abort();
    abort = undefined;
  };

  const start = (needle: string): void => {
    const ac = new AbortController();
    abort = ac;
    const hits = new Map<string, string>();
    state.set({ status: "searching", needle, hits });
    ctx
      .search(
        needle,
        (line) => {
          if (ac.signal.aborted || !alive) return;
          hits.set(line.sessionId, line.snippet);
          state.set({ status: "searching", needle, hits: new Map(hits) });
        },
        ac.signal,
      )
      .then(
        () => {
          if (ac.signal.aborted || !alive) return;
          state.set({ status: "done", needle, hits: new Map(hits) });
        },
        () => {
          if (ac.signal.aborted || !alive) return;
          state.set({ status: "failed", needle, hits: new Map(hits) });
          opts.onFail?.();
        },
      );
  };

  return {
    state,
    run(needle) {
      stop();
      if (!needle) {
        state.set(idleSearch());
        return;
      }
      state.set({ status: "searching", needle, hits: new Map() });
      timer = timers.set(() => {
        timer = undefined;
        start(needle);
      }, delay);
    },
    cancel() {
      stop();
      state.set(idleSearch());
    },
    dispose() {
      alive = false;
      stop();
    },
  };
}
