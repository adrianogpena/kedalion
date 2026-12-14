/** The lazy folder listings and the git status of one tree (explorer.md L142-145, L274-282). */
import type { FsEntry, ListSort } from "@kedalion/contract/explorer";
import { type GitMarks, marksOf } from "../model/git-marks";
import type { ChangeEvent, StateDeps } from "../types";

const GIT_DELAY_MS = 300;
const NO_MARKS = marksOf({ files: [] });

export interface ListOptions {
  exclude: string[];
  all: boolean;
  sort: ListSort;
}

export interface TreeData {
  /** Loaded folders by path; a failed reload keeps the last listing. */
  folders: Map<string, FsEntry[]>;
  /** Folders whose last listing failed; they are not asked again until `retry` or a reload. */
  failed: Set<string>;
  marks: GitMarks;
  /** The branch name, the short hash when detached, undefined outside a repository. */
  branch?: string;
  load(path: string, force?: boolean): Promise<void>;
  retry(path: string): void;
  reloadAll(): Promise<void>;
  apply(e: ChangeEvent): void;
  git(): Promise<void>;
  dispose(): void;
}

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const under = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}/`);

export function createTreeData(
  deps: Pick<StateDeps, "call" | "setting" | "notify">,
  project: string,
  options: () => ListOptions,
  changed: () => void,
): TreeData {
  const running = new Map<string, { seq: number; done: Promise<void> }>();
  let seq = 0;
  let gitSeq = 0;
  let gitTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function load(path: string, force = false): Promise<void> {
    const job = running.get(path);
    if (disposed) return Promise.resolve();
    if (!force && job) return job.done;
    if (!force && data.folders.has(path)) return Promise.resolve();
    const mine = ++seq;
    // A newer listing of the same folder, or a forgotten one, drops this result.
    const current = () => !disposed && running.get(path)?.seq === mine;
    data.failed.delete(path);
    const done = Promise.resolve()
      .then(() => deps.call("files.list", { root: project, path, ...options() }))
      .then(
        ({ entries }) => {
          if (!current()) return;
          running.delete(path);
          data.folders.set(path, entries);
          changed();
        },
        (error: unknown) => {
          if (!current()) return;
          running.delete(path);
          data.failed.add(path);
          deps.notify.errorBar("explorer", error instanceof Error ? error.message : String(error));
          changed();
        },
      );
    running.set(path, { seq: mine, done });
    return done;
  }

  function forget(dir: string): void {
    for (const map of [data.folders, running]) for (const path of [...map.keys()]) if (under(path, dir)) map.delete(path);
    for (const path of [...data.failed]) if (under(path, dir)) data.failed.delete(path);
  }

  function gitSoon(): void {
    clearTimeout(gitTimer);
    gitTimer = setTimeout(() => void data.git(), GIT_DELAY_MS);
  }

  const data: TreeData = {
    folders: new Map(),
    failed: new Set(),
    marks: NO_MARKS,
    load,
    retry: (path) => void data.failed.delete(path),
    async reloadAll() {
      data.failed.clear();
      await Promise.all([...new Set([...data.folders.keys(), ...running.keys()])].map((path) => load(path, true)));
    },
    apply(e) {
      if (e.project !== project) return;
      gitSoon();
      if (e.reload) return void data.reloadAll();
      const stale = new Set<string>();
      const byTime = options().sort === "modified";
      for (const c of e.changes) {
        if (c.kind === "changed" && !byTime) continue;
        const gone = c.kind === "renamed" ? c.from : c.kind === "deleted" ? c.path : undefined;
        if (gone) forget(gone);
        for (const p of [c.path, c.from, c.to]) if (p !== undefined) stale.add(parentOf(p));
      }
      for (const dir of stale) if (data.folders.has(dir) || running.has(dir)) void load(dir, true);
      changed();
    },
    async git() {
      if (disposed) return;
      const mine = ++gitSeq;
      const ignored = deps.setting<boolean>("explorer.gitDecorations") !== false;
      let marks = NO_MARKS;
      let branch: string | undefined;
      try {
        const status = await deps.call("git.status", { root: project, ignored });
        if (ignored) marks = marksOf(status);
        branch = status.branch;
        if (branch === "(detached)") {
          const [head] = await deps.call("git.log", { root: project, path: "", limit: 1 });
          branch = head?.short;
        }
      } catch {
        // No git or no repository: no marks and no error (explorer.md L280).
      }
      if (disposed || mine !== gitSeq || (marks.key === data.marks.key && branch === data.branch)) return;
      data.marks = marks;
      data.branch = branch;
      changed();
    },
    dispose() {
      disposed = true;
      clearTimeout(gitTimer);
      running.clear();
    },
  };
  return data;
}
