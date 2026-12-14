import type { FsEntry } from "@kedalion/contract/explorer";
import { signal } from "../../../ui/src/core/signal";
import { parentOf } from "../../src/actions/paths";
import type { UndoOp } from "../../src/model/undo";
import { createUiState } from "../../src/state/ui";
import type { ExplorerState, FileRef, NameList } from "../../src/types";

export type Answer = { ok: boolean; choice?: "alt" };

export const file = (name: string, extra: Partial<FsEntry> = {}): FsEntry => ({ name, kind: "file", size: 1, mtime: 1, ...extra });
export const dir = (name: string, extra: Partial<FsEntry> = {}): FsEntry => ({ name, kind: "dir", size: 0, mtime: 1, ...extra });

/** The state, the file actions and the byte route of one view, with every call recorded. */
export function createFakes(disk: Record<string, FsEntry[]>, opts: { settings?: Record<string, unknown>; answers?: Answer[]; dirty?: string[]; failUploads?: string[] } = {}) {
  const log: [string, ...unknown[]][] = [];
  const asked: any[] = [];
  const notices: string[] = [];
  const errors: string[] = [];
  const toasts: string[] = [];
  const records: UndoOp[] = [];
  const answers = [...(opts.answers ?? [])];
  const clock = { now: 0 };
  const load = { running: 0, max: 0 };
  const projects = ["p", "q"].map((id, position) => ({ id, path: `C:/${id}`, name: `Proj ${id}`, position }));
  const state = {
    deps: {
      call: async (name: string, input: any) => {
        if (name === "files.list") return { entries: disk[input.path] ?? [] };
        if (name === "git.status") return { branch: "main", ahead: 0, behind: 0, files: [] };
        log.push([name, input]);
        if (name === "files.downloadTicket") return { ticket: "t 1", name: input.path.split("/").at(-1) };
        return { ok: true };
      },
      setting: (key: string) => opts.settings?.[key],
      ask: { confirm: async (q: unknown) => (asked.push(q), answers.shift() ?? { ok: false }) },
      notify: { notice: (t: string) => void notices.push(t), errorBar: (_: string, t?: string) => void (t && errors.push(t)) },
      now: () => clock.now,
    },
    ui: createUiState({ load: async () => undefined, save: () => {}, flush: async () => {} }),
    projects: { list: signal(projects), loaded: signal(true), get: (id: string) => projects.find((p) => p.id === id) },
    changes: { on: () => () => {}, own: () => {} },
    names: { of: () => signal<NameList>({ entries: [], at: 1, loading: false }), ensure: async () => {}, invalidate: () => {} },
    workspace: {
      activeRoute: () => undefined,
      openFile: () => "t",
      deleted: (ref: FileRef) => void log.push(["tabs.deleted", ref.path]),
      dirtyUnder: (ref: FileRef) => (opts.dirty ?? []).filter((p) => p === ref.path || parentOf(p) === ref.path).length,
    },
  } as unknown as ExplorerState;
  return {
    state,
    log,
    asked,
    notices,
    errors,
    toasts,
    records,
    clock,
    load,
    sent: (route: string) => log.filter(([name]) => name === route).map(([, input]) => input),
    files: {
      transfer: async (...args: unknown[]) => (log.push(["transfer", ...args]), []),
      changed: async (project: string, changes: unknown) => void log.push(["changed", project, changes]),
      record: (op: UndoOp) => void records.push(op),
    },
    upload: {
      os: "win" as const,
      progress: { toast: (t: { text: string }) => void toasts.push(t.text), dismissToast: () => void toasts.push("-") },
      upload: async (ref: FileRef) => {
        load.max = Math.max(load.max, ++load.running);
        await new Promise((r) => setTimeout(r, 1));
        load.running--;
        if (opts.failUploads?.includes(ref.path)) throw new Error("disk full");
        log.push(["upload", ref.path]);
      },
    },
  };
}

export const osFile = (name: string): FileSystemEntry =>
  ({ name, isFile: true, isDirectory: false, file: (done: (f: File) => void) => done(new File(["x"], name)) }) as unknown as FileSystemEntry;

export const osDir = (name: string, children: FileSystemEntry[], batch = 2): FileSystemEntry =>
  ({
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      const left = [...children];
      return { readEntries: (done: (e: FileSystemEntry[]) => void) => done(left.splice(0, batch)) };
    },
  }) as unknown as FileSystemEntry;
