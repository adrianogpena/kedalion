// While a page subscribes to `files.changes`, every root is held by the watcher (explorer.md "Watcher").
import type { Batch } from "./topics";

export const FILES_TOPIC = "files.changes";

export interface PageWatchSource {
  /** Every root, hidden ones too, with the project list re-read. */
  roots(): Promise<{ id: string; path: string }[]>;
  acquire(rootId: string): () => void;
}

let source: PageWatchSource | undefined;
let changed: () => void = () => {};

/** The files module sets this at start. */
export function setWatchSource(next: PageWatchSource | undefined): void {
  source = next;
  changed();
}

/** A root was added, removed or moved. */
export function rootsChanged(): void {
  changed();
}

export interface PageWatch {
  /** The bus `watch` hook. */
  watch(name: string, count: number): void;
  /** Resolves when the held roots follow the current ones. */
  sync(): Promise<void>;
}

/** The app has one: the last created hears `setWatchSource` and `rootsChanged`. */
export function createPageWatch(opts: { publish(batch: Batch): void; warn?(message: string): void }): PageWatch {
  const held = new Map<string, { path: string; release(): void }>();
  let subscribers = 0;
  /** A new subscriber waits for its `overflow` messages. */
  let announce = false;
  let queue = Promise.resolve();

  const releaseAll = () => {
    for (const h of held.values()) h.release();
    held.clear();
  };

  async function follow(): Promise<void> {
    if (!source || !subscribers) return;
    const roots = await source.roots();
    if (!subscribers) return;
    const paths = new Map(roots.map((r) => [r.id, r.path]));
    for (const [id, h] of held) {
      if (paths.get(id) === h.path) continue;
      h.release();
      held.delete(id);
    }
    for (const r of roots) if (!held.has(r.id)) held.set(r.id, { path: r.path, release: source.acquire(r.id) });
    if (!announce) return;
    announce = false;
    for (const r of roots) opts.publish({ project: r.id, changes: [], overflow: true });
  }

  const sync = () => (queue = queue.then(follow).catch((e) => opts.warn?.(`files.changes watch failed: ${(e as Error).message}`)));
  changed = () => void sync();

  return {
    watch(name, count) {
      if (name !== FILES_TOPIC) return;
      const added = count > subscribers;
      subscribers = count;
      if (!count) {
        announce = false;
        releaseAll();
      } else if (added) {
        announce = true;
        void sync();
      }
    },
    sync,
  };
}
