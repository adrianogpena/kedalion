/** Projects over `projects.*` and the topic `projects`. */
import type { Project } from "@kedalion/contract/explorer";
import { signal } from "../../../ui/src/core/signal";
import type { FileRef, Projects, StateDeps } from "../types";

const isWindows = (root: string): boolean => /^[A-Za-z]:([\\/]|$)/.test(root) || root.startsWith("\\\\");

/** `abs` relative to `root` (whole segments only), or undefined when it is not under it. */
function relative(root: string, abs: string): { length: number; path: string } | undefined {
  const windows = isWindows(root);
  const clean = (p: string) => (windows ? p.replaceAll("\\", "/") : p).replace(/\/+$/, "");
  const fold = (p: string) => (windows ? p.toLowerCase() : p);
  const base = clean(root);
  const full = clean(abs);
  if (fold(full.slice(0, base.length)) !== fold(base)) return undefined;
  if (full.length !== base.length && full[base.length] !== "/") return undefined;
  return { length: base.length, path: full.slice(base.length + 1) };
}

export function createProjects(deps: Pick<StateDeps, "call" | "onTopic">): Projects {
  const list = signal<Project[]>([]);
  const loaded = signal(false);
  let fromTopic = false;
  let disposed = false;

  const replace = (next: Project[]) => {
    list.set(next);
    loaded.set(true);
  };
  const off = deps.onTopic("projects", (data) => {
    if (disposed || !Array.isArray(data)) return;
    fromTopic = true;
    replace(data as Project[]);
  });
  deps.call("projects.list", {}).then(
    (r) => {
      if (!disposed && !fromTopic) replace(r.projects);
    },
    // The topic sends the whole list on subscribe, so a failed first call needs no report.
    () => {},
  );

  return {
    list,
    loaded,
    get: (id) => list.get().find((p) => p.id === id),
    locate(abs): FileRef | undefined {
      let best: { project: string; length: number; path: string } | undefined;
      for (const p of list.get()) {
        const r = relative(p.path, abs);
        if (r && (!best || r.length > best.length)) best = { project: p.id, ...r };
      }
      return best && { project: best.project, path: best.path };
    },
    create: (name, path) => deps.call("projects.create", { name, path }),
    update: (id, patch) => deps.call("projects.update", { id, ...patch }),
    async remove(id) {
      await deps.call("projects.delete", { id });
    },
    dispose() {
      disposed = true;
      off();
    },
  };
}
