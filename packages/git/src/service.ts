import { lstat, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AppError } from "@kedalion/contract";
import type { FilesService } from "@kedalion/files";
import type { run as procRun } from "@kedalion/proc";
import {
  FILTER_CONFIG_ARGS,
  QUICK_TIMEOUT_MS,
  SLOW_TIMEOUT_MS,
  baseArgs,
  branchesArgs,
  filterNames,
  logArgs,
  numstatArgs,
  showArgs,
  statusArgs,
} from "./argv";
import {
  looksBinary,
  parseBranches,
  parseDiffAttr,
  parseLog,
  parseNumstat,
  parsePorcelainV2,
  type Counts,
  type GitBranch,
  type GitCommit,
  type GitFile,
} from "./parse";

export type GitRun = typeof procRun;

export const gitMissing = () => new AppError("internal", "gitMissing", "Git was not found on PATH.");
export const gitTimeout = () => new AppError("internal", "gitTimeout", "Git took too long to answer.");
export const notARepo = () => new AppError("invalid", "notARepo", "This folder is not in a Git repository.");
export const gitDubiousOwnership = (detail?: string) =>
  new AppError("invalid", "gitDubiousOwnership", "Git refuses this folder: its owner differs. Add it to safe.directory.", detail);
export const badRequest = () => new AppError("invalid", "badRequest", "Invalid request.");
export const notADir = () => new AppError("invalid", "notADir", "This is not a folder.");

/** The first stderr line without a leading `fatal: ` / `error: `, cut at 300 chars. */
export function humanizeGitError(stderr: string): string {
  const line = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  const text = (line ?? "").replace(/^(fatal|error): /i, "").trim();
  return text ? text.slice(0, 300) : "Git failed.";
}

export function failureOf(stderr: string): AppError {
  if (/dubious ownership/i.test(stderr)) return gitDubiousOwnership(stderr.trim());
  if (/not a git repository/i.test(stderr)) return notARepo();
  return new AppError("internal", "gitFailed", humanizeGitError(stderr), stderr.trim());
}

export type InProgress = "rebase" | "merge" | "cherry-pick" | "revert" | "bisect";

const IN_PROGRESS_MARKERS: [InProgress, string][] = [
  ["rebase", "rebase-merge"],
  ["rebase", "rebase-apply"],
  ["merge", "MERGE_HEAD"],
  ["cherry-pick", "CHERRY_PICK_HEAD"],
  ["revert", "REVERT_HEAD"],
  ["bisect", "BISECT_LOG"],
];

export interface GitStatus {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  files: GitFile[];
  inProgress?: InProgress;
  ignored?: string[];
}

export interface GitLightStatus {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  dirty: number;
}

export interface StatusOptions {
  /** The folder the call is about (an absolute path). */
  cwd: string;
  light?: boolean;
  ignored?: boolean;
  /** `false` lists no untracked files (default true). */
  untracked?: boolean;
}

export type FileFrom = "head" | "index" | "commit" | "parent";
export type GitFileContent = { text: string } | { binary: true } | { tooLarge: true } | { missing: true };

export interface GitService {
  status(opts: StatusOptions & { light: true }): Promise<GitLightStatus>;
  status(opts: StatusOptions): Promise<GitStatus>;
  /** `path` is relative to `cwd`, with `/` separators. */
  file(opts: { cwd: string; path: string; from: FileFrom; commit?: string }): Promise<GitFileContent>;
  log(opts: { cwd: string; path?: string; skip?: number; limit?: number }): Promise<GitCommit[]>;
  branches(opts: { cwd: string }): Promise<{ head: string; branches: GitBranch[] }>;
  /** Releases the watch handles and drops the cache. */
  stop(): void;
}

export interface GitDeps {
  run: GitRun;
  files: Pick<FilesService, "rootOfPath" | "watch">;
}

export const MAX_FILE_BYTES = 2_000_000;
export const MAX_UNTRACKED_BYTES = 1_000_000;
const LOG_PAGE = 50;
const MAX_LOG_PAGE = 200;
const HASH = /^[0-9a-f]{7,40}$/;

interface Repo {
  top: string;
  prefix: string;
  gitDir: string;
  filters: string[];
}

/** A repo whose results are cached: its top-level lies under a root with a running watcher. */
interface Entry {
  key: string;
  rootId: string;
  release: () => void;
  version: number;
  results: Map<string, unknown>;
  cwds: Set<string>;
}

const pathKey = (p: string) => {
  const r = resolve(p);
  return process.platform === "win32" || process.platform === "darwin" ? r.toLowerCase() : r;
};

export function createGitService(deps: GitDeps): GitService {
  const { run, files } = deps;
  const entries = new Map<string, Entry>();
  const resolved = new Map<string, { repo: Repo; entry: Entry }>();
  let off: (() => void) | undefined;

  const drop = (entry: Entry) => {
    entry.release();
    entries.delete(entry.key);
    for (const c of entry.cwds) resolved.delete(c);
  };

  const invalidate = (rootId: string) => {
    for (const e of entries.values()) {
      if (e.rootId !== rootId) continue;
      e.version++;
      e.results.clear();
      for (const c of e.cwds) resolved.delete(c);
      e.cwds.clear();
    }
  };

  async function raw(cwd: string, args: string[], timeout: number, filters: string[] = []) {
    try {
      const r = await run("git", [...baseArgs(cwd, filters), ...args], { timeout });
      if (r.timedOut) throw gitTimeout();
      return r;
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw gitMissing();
    }
  }

  async function ok(cwd: string, args: string[], timeout: number, filters: string[] = []): Promise<string> {
    const r = await raw(cwd, args, timeout, filters);
    if (r.code !== 0) throw failureOf(r.stderr);
    return r.stdout;
  }

  async function locate(cwd: string): Promise<{ repo: Repo; entry?: Entry }> {
    const ck = pathKey(cwd);
    const hit = resolved.get(ck);
    if (hit && files.watch.running(hit.entry.rootId)) return hit;
    if (hit) drop(hit.entry);
    const lines = (await ok(cwd, ["rev-parse", "--show-toplevel", "--show-prefix", "--absolute-git-dir"], QUICK_TIMEOUT_MS)).split(/\r?\n/);
    const top = (lines[0] ?? "").trim();
    if (!top) throw notARepo();
    const cfg = await raw(cwd, [...FILTER_CONFIG_ARGS], QUICK_TIMEOUT_MS);
    const repo: Repo = {
      top,
      prefix: (lines[1] ?? "").trim(),
      gitDir: (lines[2] ?? "").trim(),
      filters: cfg.code === 0 ? filterNames(cfg.stdout) : [],
    };
    const root = files.rootOfPath(top);
    if (!root || !files.watch.running(root.id)) return { repo };
    const tk = pathKey(top);
    let entry = entries.get(tk);
    if (!entry) {
      off ??= files.watch.onBatch((b) => invalidate(b.project));
      entry = { key: tk, rootId: root.id, release: files.watch.acquire(root.id), version: 0, results: new Map(), cwds: new Set() };
      entries.set(tk, entry);
    }
    entry.cwds.add(ck);
    const found = { repo, entry };
    resolved.set(ck, found);
    return found;
  }

  /** Runs `fn`; a cached result is reused until the watcher reports a change under the repo. */
  async function cached<T>(entry: Entry | undefined, key: string, fn: () => Promise<T>): Promise<T> {
    if (entry && entries.get(entry.key) === entry && entry.results.has(key)) return entry.results.get(key) as T;
    const version = entry?.version;
    const value = await fn();
    if (entry && entries.get(entry.key) === entry && entry.version === version) entry.results.set(key, value);
    return value;
  }

  async function inProgressOf(gitDir: string): Promise<InProgress | undefined> {
    for (const [kind, marker] of IN_PROGRESS_MARKERS) {
      if (await stat(join(gitDir, marker)).then(() => true, () => false)) return kind;
    }
    return undefined;
  }

  async function countUntracked(cwd: string, path: string): Promise<Counts> {
    try {
      const full = join(cwd, path);
      const st = await lstat(full);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_UNTRACKED_BYTES) return {};
      const bytes = await readFile(full);
      if (looksBinary(bytes)) return {};
      let n = 0;
      for (const b of bytes) if (b === 10) n++;
      if (bytes.length && bytes[bytes.length - 1] !== 10) n++;
      return { added: n, removed: 0 };
    } catch {
      return {};
    }
  }

  async function fullStatus(opts: StatusOptions, repo: Repo): Promise<GitStatus> {
    const { cwd } = opts;
    const parsed = parsePorcelainV2(await ok(cwd, statusArgs({ ignored: opts.ignored, untracked: opts.untracked }), SLOW_TIMEOUT_MS, repo.filters));
    const numstat = (cached: boolean) =>
      raw(cwd, numstatArgs(cached), SLOW_TIMEOUT_MS, repo.filters).then(
        (r) => (r.code === 0 ? parseNumstat(r.stdout) : new Map<string, Counts>()),
        () => new Map<string, Counts>(),
      );
    const [work, staged, inProgress] = await Promise.all([numstat(false), numstat(true), inProgressOf(repo.gitDir)]);
    const strip = (p: string) => (repo.prefix && p.startsWith(repo.prefix) ? p.slice(repo.prefix.length) : p);
    const list = await Promise.all(
      parsed.files.map(async (f): Promise<GitFile> => {
        const path = strip(f.path);
        const base: GitFile = { ...f, path, ...(f.origPath !== undefined && { origPath: strip(f.origPath) }) };
        if (f.group === "staged") return { ...base, ...staged.get(path) };
        if (f.group === "unstaged") return { ...base, ...work.get(path) };
        if (f.group === "untracked") return { ...base, ...(await countUntracked(cwd, path)) };
        return base;
      }),
    );
    return {
      branch: parsed.branch,
      ...(parsed.upstream !== undefined && { upstream: parsed.upstream }),
      ahead: parsed.ahead,
      behind: parsed.behind,
      files: list,
      ...(inProgress && { inProgress }),
      ...(opts.ignored && { ignored: (parsed.ignored ?? []).map(strip) }),
    };
  }

  async function lightStatus(cwd: string, repo: Repo): Promise<GitLightStatus> {
    const out = await ok(cwd, statusArgs({ light: true }), SLOW_TIMEOUT_MS, repo.filters);
    const p = parsePorcelainV2(out);
    return {
      branch: p.branch,
      ...(p.upstream !== undefined && { upstream: p.upstream }),
      ahead: p.ahead,
      behind: p.behind,
      dirty: countEntries(out),
    };
  }

  function countEntries(out: string): number {
    let n = 0;
    for (const t of out.split("\0")) if (t && t[0] !== "#") n++;
    return n;
  }

  /** Any failure of "not a repo" kind forgets the folder, so a later `git init` is seen. */
  async function guarded<T>(cwd: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AppError && e.code === "notARepo") {
        const hit = resolved.get(pathKey(cwd));
        if (hit) drop(hit.entry);
      }
      throw e;
    }
  }

  const service: GitService = {
    status: ((opts: StatusOptions): Promise<GitStatus | GitLightStatus> =>
      guarded(opts.cwd, async () => {
        const { repo, entry } = await locate(opts.cwd);
        const key = JSON.stringify(["status", pathKey(opts.cwd), !!opts.light, !!opts.ignored, opts.untracked !== false]);
        return cached<GitStatus | GitLightStatus>(entry, key, () => (opts.light ? lightStatus(opts.cwd, repo) : fullStatus(opts, repo)));
      })) as GitService["status"],

    file: ({ cwd, path, from, commit }) =>
      guarded(cwd, async () => {
        if (from !== "head" && from !== "index" && from !== "commit" && from !== "parent") throw badRequest();
        if ((from === "commit" || from === "parent") && !HASH.test(commit ?? "")) throw badRequest();
        if (!path || path.includes("\0")) throw badRequest();
        const { repo } = await locate(cwd);
        const tree = from === "head" ? "HEAD" : from === "index" ? "" : from === "commit" ? commit! : `${commit}^`;
        const rev = `${tree}:${repo.prefix}${path}`;
        const size = await raw(cwd, ["cat-file", "-s", rev], QUICK_TIMEOUT_MS, repo.filters);
        if (size.code !== 0) {
          const e = failureOf(size.stderr);
          if (e.code === "notARepo" || e.code === "gitDubiousOwnership") throw e;
          return { missing: true };
        }
        if (Number(size.stdout.trim()) > MAX_FILE_BYTES) return { tooLarge: true };
        const attr = await raw(cwd, ["check-attr", "-z", "diff", "--", `${repo.prefix}${path}`], QUICK_TIMEOUT_MS, repo.filters).then(
          (r) => (r.code === 0 ? parseDiffAttr(r.stdout) : undefined),
          () => undefined,
        );
        if (attr === "binary") return { binary: true };
        const text = await ok(cwd, showArgs(rev), QUICK_TIMEOUT_MS, repo.filters);
        if (attr !== "text" && looksBinary(new TextEncoder().encode(text.slice(0, 8192)))) return { binary: true };
        return { text };
      }),

    log: ({ cwd, path, skip, limit }) =>
      guarded(cwd, async () => {
        const { repo } = await locate(cwd);
        const s = Math.max(0, Math.floor(Number(skip) || 0));
        const n = Math.min(MAX_LOG_PAGE, Math.max(1, Math.floor(Number(limit) || LOG_PAGE)));
        const r = await raw(cwd, logArgs(path ?? "", s, n), SLOW_TIMEOUT_MS, repo.filters);
        if (r.code !== 0) {
          if (/does not have any commits/i.test(r.stderr)) return [];
          throw failureOf(r.stderr);
        }
        return parseLog(r.stdout);
      }),

    branches: ({ cwd }) =>
      guarded(cwd, async () => {
        const { repo } = await locate(cwd);
        const [list, head] = await Promise.all([
          ok(cwd, branchesArgs(), QUICK_TIMEOUT_MS, repo.filters),
          raw(cwd, ["branch", "--show-current"], QUICK_TIMEOUT_MS, repo.filters),
        ]);
        return { head: head.code === 0 ? head.stdout.trim() : "", branches: parseBranches(list) };
      }),

    stop() {
      off?.();
      off = undefined;
      for (const e of [...entries.values()]) drop(e);
      resolved.clear();
    },
  };
  return service;
}
