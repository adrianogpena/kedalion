/** Name index over the `files.names` stream (explorer.md L158). */
import type { SearchHit } from "@kedalion/contract/explorer";
import { effect, signal, type Signal } from "../../../ui/src/core/signal";
import type { Changes, NameIndex, NameList, StateDeps } from "../types";

const FRESH_MS = 30_000;

interface Job {
  abort: AbortController;
  done: Promise<void>;
}

interface Slot {
  list: Signal<NameList>;
  /** The last value set, so `ensure` never subscribes its caller to the signal. */
  value: NameList;
  stale: boolean;
  job?: Job;
}

export function createNames(deps: Pick<StateDeps, "stream" | "setting" | "now">, changes: Pick<Changes, "on">): NameIndex {
  const slots = new Map<string, Slot>();
  let exclude: string | undefined;
  let disposed = false;

  function slot(project: string): Slot {
    let s = slots.get(project);
    if (!s) {
      const value: NameList = { entries: [], at: 0, loading: false };
      s = { list: signal(value), value, stale: false };
      slots.set(project, s);
    }
    return s;
  }

  function publish(s: Slot, value: NameList): void {
    s.value = value;
    s.list.set(value);
  }

  /** Empties every list when `explorer.exclude` changed. Returns the current globs. */
  function syncExclude(): string[] {
    const globs = deps.setting<string[] | undefined>("explorer.exclude") ?? [];
    const key = JSON.stringify(globs);
    const changed = exclude !== undefined && key !== exclude;
    exclude = key;
    if (changed) {
      for (const s of slots.values()) {
        s.job?.abort.abort();
        s.job = undefined;
        s.stale = false;
        publish(s, { entries: [], at: 0, loading: false });
      }
    }
    return globs;
  }

  function load(project: string, s: Slot, globs: string[]): Promise<void> {
    const abort = new AbortController();
    let finish!: () => void;
    const job: Job = { abort, done: new Promise<void>((resolve) => (finish = resolve)) };
    s.job = job;
    s.stale = false;
    publish(s, { entries: s.value.entries, at: s.value.at, loading: true });
    const found: SearchHit[] = [];
    const end = (value: () => NameList) => {
      // An aborted job was replaced or disposed: its result is dropped.
      if (s.job === job && !abort.signal.aborted) {
        s.job = undefined;
        publish(s, value());
      }
      finish();
    };
    const fail = (error: unknown) =>
      end(() => {
        s.stale = true;
        return { entries: s.value.entries, at: s.value.at, loading: false, error: error instanceof Error ? error.message : String(error) };
      });
    try {
      deps
        .stream("files.names", { root: project, exclude: globs }, (hit) => found.push(hit), abort.signal)
        .then(() => end(() => ({ entries: found, at: deps.now(), loading: false })), fail);
    } catch (error) {
      fail(error);
    }
    return job.done;
  }

  const stopExclude = effect(() => {
    syncExclude();
  });
  const off = changes.on((e) => {
    const s = slots.get(e.project);
    if (s && (e.reload || e.changes.some((c) => c.kind !== "changed"))) s.stale = true;
  });

  return {
    of: (project) => slot(project).list,
    ensure(project) {
      if (disposed) return Promise.resolve();
      const globs = syncExclude();
      const s = slot(project);
      if (s.job) return s.job.done;
      if (!s.stale && s.value.at && deps.now() - s.value.at < FRESH_MS) return Promise.resolve();
      return load(project, s, globs);
    },
    invalidate(project) {
      const s = slots.get(project);
      if (s) s.stale = true;
    },
    dispose() {
      disposed = true;
      off();
      stopExclude();
      for (const s of slots.values()) {
        s.job?.abort.abort();
        s.job = undefined;
      }
    },
  };
}
