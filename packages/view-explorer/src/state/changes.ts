/** `files.changes` for the view (explorer.md L141). */
import type { FileBatch, FileChange } from "@kedalion/contract/explorer";
import type { ChangeEvent, Changes, StateDeps } from "../types";

/** How long the changes of an own operation are dropped. */
const OWN_MS = 1000;

export function createChanges(deps: Pick<StateDeps, "onTopic" | "now">): Changes {
  const listeners = new Set<(e: ChangeEvent) => void>();
  /** project -> path -> time the drop ends. */
  const owned = new Map<string, Map<string, number>>();
  /** Projects that changed while the document was hidden. */
  const missed = new Set<string>();

  const hidden = () => document.visibilityState === "hidden";

  function isOwn(project: string, c: FileChange): boolean {
    const paths = owned.get(project);
    if (!paths) return false;
    const now = deps.now();
    return [c.path, c.from, c.to].some((p) => p !== undefined && now < (paths.get(p) ?? 0));
  }

  function emit(e: ChangeEvent): void {
    for (const fn of [...listeners]) {
      try {
        fn(e);
      } catch (error) {
        console.error("files.changes listener failed", error);
      }
    }
  }

  const off = deps.onTopic("files.changes", (data) => {
    const batch = data as FileBatch;
    const reload = batch.overflow === true;
    const changes = reload ? [] : batch.changes.filter((c) => !isOwn(batch.project, c));
    if (!reload && !changes.length) return;
    if (hidden()) missed.add(batch.project);
    else emit({ project: batch.project, changes, reload });
  });

  function onVisibility(): void {
    if (hidden()) return;
    const projects = [...missed];
    missed.clear();
    for (const project of projects) emit({ project, changes: [], reload: true });
  }
  document.addEventListener("visibilitychange", onVisibility);

  return {
    on(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    own(project, paths) {
      const now = deps.now();
      const map = owned.get(project) ?? new Map<string, number>();
      for (const [path, until] of map) if (until <= now) map.delete(path);
      for (const path of paths) map.set(path, now + OWN_MS);
      owned.set(project, map);
    },
    dispose() {
      off();
      document.removeEventListener("visibilitychange", onVisibility);
      listeners.clear();
      owned.clear();
      missed.clear();
    },
  };
}
