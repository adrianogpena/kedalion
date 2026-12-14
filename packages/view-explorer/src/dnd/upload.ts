/** Files and folders dropped from the OS into a tree folder (explorer.md L156). */
import { notify, type Notify } from "../../../ui/src/core/services";
import type { FileActions } from "../actions/files";
import { join, type Os, osOf } from "../actions/paths";
import { uploadFile } from "../state/raw";
import { actionStrings as A } from "../strings/actions";
import { dndStrings as S } from "../strings/dnd";
import type { ExplorerState, FileRef } from "../types";
import { type DroppedTree, freeName, walkEntry } from "./os-drop";

const PARALLEL = 3;
const ERROR_KEY = "explorer.upload";

export interface UploadOptions {
  os?: Os;
  progress?: Pick<Notify, "toast" | "dismissToast">;
  upload?(ref: FileRef, body: Blob): Promise<unknown>;
}

type Choice = "skip" | "keepBoth" | "replace";
interface Job {
  /** The new path of the dropped entry. */
  top: string;
  tree: DroppedTree;
  /** The taken path to delete first. */
  replace?: string;
}

const textOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Resolves the new paths in `dest`; failures go to the error bar. */
export async function uploadEntries(
  state: ExplorerState,
  files: Pick<FileActions, "changed" | "record">,
  entries: readonly FileSystemEntry[],
  dest: FileRef,
  opts: UploadOptions = {},
): Promise<string[]> {
  const { deps, workspace } = state;
  const { project } = dest;
  const progress = opts.progress ?? notify;
  const upload = opts.upload ?? uploadFile;
  const os = opts.os ?? osOf();
  const fold = (name: string): string => (os === "linux" ? name : name.toLowerCase());

  async function choose(name: string, more: boolean): Promise<{ choice: Choice; all: boolean }> {
    const lost = workspace.dirtyUnder({ project, path: join(dest.path, name) });
    const answer = await deps.ask.confirm({
      title: A.existsTitle,
      message: lost ? `${A.existsBody(name)} ${A.replace}: ${A.dirtyLost(lost)}` : A.existsBody(name),
      ok: A.keepBoth,
      alt: { label: A.replace, danger: true },
      cancel: S.skip,
    });
    const choice: Choice = !answer.ok ? "skip" : answer.choice === "alt" ? "replace" : "keepBoth";
    if (!more) return { choice, all: false };
    const message = choice === "skip" ? S.skipAll : A.allBody(choice);
    return { choice, all: (await deps.ask.confirm({ title: A.allTitle, message, ok: A.all, cancel: A.onlyThis })).ok };
  }

  /** Every question and every folder read comes before the first change on disk. */
  async function plan(): Promise<Job[]> {
    const listed = await deps.call("files.list", { root: project, path: dest.path, all: true });
    const onDisk = new Map(listed.entries.map((e) => [fold(e.name), e.name]));
    const taken = new Set(onDisk.keys());
    const jobs: Job[] = [];
    let forAll: Choice | undefined;
    for (const [index, entry] of entries.entries()) {
      let name = entry.name;
      let replace: string | undefined;
      const existing = onDisk.get(fold(name));
      if (existing !== undefined) {
        let choice = forAll;
        if (!choice) {
          const picked = await choose(existing, entries.slice(index + 1).some((e) => onDisk.has(fold(e.name))));
          choice = picked.choice;
          if (picked.all) forAll = choice;
        }
        if (choice === "skip") continue;
        if (choice === "replace") replace = join(dest.path, existing);
      }
      if (!replace) name = freeName(name, entry.isDirectory, taken, fold);
      taken.add(fold(name));
      jobs.push({ top: join(dest.path, name), tree: await walkEntry(entry), replace });
    }
    return jobs;
  }

  async function send(jobs: Job[]): Promise<string[]> {
    const created = new Set<string>();
    let failed = 0;
    let firstError: unknown;
    const attempt = async (job: Job, rel: string[], run: (path: string) => Promise<unknown>): Promise<void> => {
      const path = [job.top, ...rel.slice(1)].join("/");
      state.changes.own(project, [path]);
      try {
        await run(path);
        created.add(job.top);
      } catch (error) {
        failed++;
        firstError ??= error;
      }
      // A long upload outlives the first mark.
      state.changes.own(project, [path]);
    };

    const queue = jobs.flatMap((job) => job.tree.files.map((f) => ({ job, ...f })));
    const total = queue.length;
    const key = `explorer.upload.${crypto.randomUUID()}`;
    let done = 0;
    const show = () => {
      if (total) progress.toast({ key, level: "info", text: S.adding(done, total), progress: { done, total } });
    };
    show();
    try {
      for (const { replace } of jobs) {
        if (!replace) continue;
        state.changes.own(project, [replace]);
        await deps.call("files.delete", { root: project, paths: [replace] });
        workspace.deleted({ project, path: replace });
        await files.changed(project, [{ path: replace, kind: "deleted" }]);
      }
      for (const job of jobs) {
        for (const rel of job.tree.emptyDirs) await attempt(job, rel, (path) => deps.call("files.create", { root: project, path, kind: "dir" }));
      }
      const worker = async (): Promise<void> => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const { job, rel, file } = next;
          await attempt(job, rel, (path) => upload({ project, path }, file));
          done++;
          show();
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
    } finally {
      if (total) progress.dismissToast?.(key);
    }

    const paths = jobs.map((j) => j.top).filter((top) => created.has(top));
    if (paths.length) {
      files.record({ kind: "copy", project, paths });
      await files.changed(project, paths.map((path) => ({ path, kind: "created" })));
    }
    if (failed) deps.notify.errorBar(ERROR_KEY, S.failed(failed, textOf(firstError)));
    else if (paths.length) deps.notify.notice(S.added(paths.length === 1 ? paths[0]!.slice(paths[0]!.lastIndexOf("/") + 1) : A.items(paths.length)));
    return paths;
  }

  deps.notify.errorBar(ERROR_KEY, undefined);
  try {
    return await send(await plan());
  } catch (error) {
    deps.notify.errorBar(ERROR_KEY, textOf(error));
    return [];
  }
}
