import { statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

export const FILE_STATUS_MAX_FILES = 400;
export const FILE_STATUS_TIMEOUT_MS = 8000;
const DRIFT_MARGIN_MS = 3000;

export type FileGit = "untracked" | "deleted" | "added" | "modified" | "conflict" | "outside" | "clean";

interface Touched {
  edited: boolean;
  lastTs?: number;
  gone: boolean;
}

interface StepLike {
  kind?: unknown;
  file?: unknown;
  edits?: unknown;
  ts?: unknown;
  shellFiles?: unknown;
}

/** Files the steps touched (up to 400), with whether they were changed, the last change time and whether the last change removed them. */
export function touchedFiles(steps: readonly unknown[]): Map<string, Touched> {
  const m = new Map<string, Touched>();
  const mark = (file: string, edited: boolean, ts: number | undefined, gone: boolean) => {
    const x = m.get(file) ?? { edited: false, gone: false };
    if (edited) {
      x.edited = true;
      x.gone = gone;
      if (ts !== undefined && (x.lastTs === undefined || ts > x.lastTs)) x.lastTs = ts;
    }
    m.set(file, x);
  };
  for (const raw of steps) {
    const s = raw as StepLike;
    if (s.kind !== "tool") continue;
    const ts = typeof s.ts === "number" ? s.ts : undefined;
    if (typeof s.file === "string" && s.file) mark(s.file, s.edits !== undefined, ts, false);
    if (Array.isArray(s.shellFiles)) {
      for (const f of s.shellFiles as { path?: unknown; op?: unknown }[]) {
        if (typeof f?.path !== "string") continue;
        mark(f.path, f.op !== "restore", ts, f.op === "delete" || f.op === "move-from");
      }
    }
  }
  return new Map([...m].slice(0, FILE_STATUS_MAX_FILES));
}

const statOf = (p: string): { mtimeMs: number } | undefined => {
  try {
    return statSync(p);
  } catch {
    return undefined;
  }
};

/** Files whose disk state no longer matches the session's last change: modified afterwards, missing, or back after a delete. */
export function diskDrift(touched: ReadonlyMap<string, Touched>, stat: (p: string) => { mtimeMs: number } | undefined = statOf): Record<string, "changed" | "missing"> {
  const out: Record<string, "changed" | "missing"> = {};
  for (const [file, info] of touched) {
    if (!info.edited || !isAbsolute(file)) continue;
    const st = stat(file);
    if (info.gone) {
      if (st) out[file] = "changed";
    } else if (!st) out[file] = "missing";
    else if (info.lastTs !== undefined && st.mtimeMs > info.lastTs + DRIFT_MARGIN_MS) out[file] = "changed";
  }
  return out;
}

export interface GitFileLike {
  path: string;
  index: string;
  worktree: string;
  group: string;
}

const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();

function standing(f: GitFileLike): FileGit {
  if (f.group === "untracked") return "untracked";
  if (f.group === "conflict") return "conflict";
  if (f.index === "D" || f.worktree === "D") return "deleted";
  if (f.index === "A") return "added";
  return "modified";
}

/** Git standing of the touched files relative to the repository status of `cwd`; a file outside `cwd` is `outside`. */
export function gitStanding(touched: ReadonlyMap<string, unknown>, cwd: string, files: readonly GitFileLike[]): Record<string, FileGit> {
  const byPath = new Map(files.map((f) => [norm(f.path), f]));
  const out: Record<string, FileGit> = {};
  for (const file of touched.keys()) {
    const rel = relative(cwd, resolve(cwd, file)).replace(/\\/g, "/");
    if (rel === "" || rel.startsWith("..") || /^[A-Za-z]:/.test(rel)) {
      out[file] = "outside";
      continue;
    }
    const hit = byPath.get(norm(rel));
    out[file] = hit ? standing(hit) : "clean";
  }
  return out;
}

export interface FileStatusDeps {
  git: { status(opts: { cwd: string }): Promise<{ files: GitFileLike[] }> };
  stat?: (p: string) => { mtimeMs: number } | undefined;
  timeoutMs?: number;
}

/** `trace.files`: `{status{file}, disk{file}}`; the git call is cut at 8 s and then `status` is empty. */
export async function fileStatus(steps: readonly unknown[], cwd: string | undefined, deps: FileStatusDeps): Promise<{ status: Record<string, FileGit>; disk: Record<string, "changed" | "missing"> }> {
  const touched = touchedFiles(steps);
  const disk = diskDrift(touched, deps.stat);
  if (!cwd || touched.size === 0) return { status: {}, disk };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const git = await Promise.race([
      deps.git.status({ cwd }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), deps.timeoutMs ?? FILE_STATUS_TIMEOUT_MS);
      }),
    ]);
    return { status: gitStanding(touched, cwd, git.files), disk };
  } catch {
    return { status: {}, disk };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
