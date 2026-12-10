import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { SessionRow } from "../types";
import { HEAD_BYTES, parseLines, readRange, type Entry } from "./util";

const SYNTHETIC = ["<command-name>", "<local-command-", "<command-message>", "<system-reminder>", "<usage>", "<bash-input>", "<bash-stdout>", "<bash-stderr>"];
const ID_RE = /^[\w][\w.-]*$/;

/** Claude's folder name of a directory: every non-alphanumeric character becomes `-`. */
export function encodeFolderName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

/** `C--x-y` => `C:\x\y`, else `-` => `/`; a fallback when no transcript line has a cwd. */
export function decodeFolderName(name: string): string {
  const m = /^([A-Za-z])--(.*)$/.exec(name);
  if (m) return `${m[1]}:\\${m[2]!.replace(/-/g, "\\")}`;
  return name.replace(/-/g, "/");
}

function textOf(entry: Entry): string | undefined {
  const content = entry.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.find((c) => c?.type === "text" && typeof c.text === "string")?.text;
  return undefined;
}

/** The text of a real user prompt, or undefined for synthetic turns and tool results. */
export function realPrompt(entry: Entry): string | undefined {
  if (entry.type !== "user" || entry.isMeta === true || entry.isSidechain === true) return undefined;
  const content = entry.message?.content;
  if (Array.isArray(content) && content.some((c) => c?.type === "tool_result")) return undefined;
  const text = textOf(entry);
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed || SYNTHETIC.some((p) => trimmed.startsWith(p))) return undefined;
  return trimmed;
}

function commandPrompt(entry: Entry): string | undefined {
  if (entry.type !== "user" || entry.isMeta === true || entry.isSidechain === true) return undefined;
  const text = textOf(entry);
  const name = text && /<command-name>\s*(\/?[^<\s]+)\s*<\/command-name>/.exec(text)?.[1];
  if (!name) return undefined;
  const args = /<command-args>([^<]*)<\/command-args>/.exec(text)?.[1]?.trim();
  return args ? `${name} ${args}` : name;
}

function entryTitle(e: Entry): { kind: "summary" | "ai" | "custom"; value: string } | undefined {
  const [kind, v] = e.type === "summary" ? (["summary", e.summary] as const) : e.type === "ai-title" ? (["ai", e.aiTitle] as const) : e.type === "custom-title" ? (["custom", e.customTitle] as const) : [undefined, undefined];
  return kind && typeof v === "string" && v.trim() ? { kind, value: v.trim() } : undefined;
}

function truncate(s: string, n = 80): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

export function isSessionId(stem: string): boolean {
  return ID_RE.test(stem) && !stem.includes("..") && !stem.startsWith("agent-");
}

export type ParsedTranscript = Omit<SessionRow, "account" | "offset" | "tokens" | "agentsPending" | "cacheState" | "project">;

/** Head/tail (64 KB each) facts of a transcript; null when the file is not a session (all sidechain, or neither prompt nor title). */
export function tryParseTranscript(file: string, stat: { size: number; mtime: number }): ParsedTranscript | null {
  const size = stat.size;
  const head = parseLines(readRange(file, 0, Math.min(size, HEAD_BYTES)), false, size > HEAD_BYTES);
  const tail = size > HEAD_BYTES ? parseLines(readRange(file, size - HEAD_BYTES, HEAD_BYTES), true, false) : [];
  if (head.length > 0 && head.every((e) => e.isSidechain === true)) return null;
  const id = basename(file).replace(/\.jsonl$/, "");
  let cwd: string | undefined;
  let gitBranch: string | undefined;
  let firstPrompt: string | undefined;
  let command: string | undefined;
  let answered = false;
  const keys: string[] = [];
  for (const e of head) {
    if (e.isSidechain === true) continue;
    if (!cwd && typeof e.cwd === "string" && e.cwd) cwd = e.cwd;
    if (!gitBranch && typeof e.gitBranch === "string" && e.gitBranch) gitBranch = e.gitBranch;
    const p = realPrompt(e);
    if (p) {
      if (!firstPrompt) firstPrompt = p;
      if (keys.length < 5) keys.push(truncate(p, 200));
    }
    if (!command) command = commandPrompt(e);
    else if (e.type === "user" && e.isMeta === true) answered = true;
    else if (e.type === "assistant" && e.message?.model !== "<synthetic>") answered = true;
  }
  if (!firstPrompt && answered) firstPrompt = command;
  let title: string | undefined;
  let aiTitle: string | undefined;
  let customTitle: string | undefined;
  let model: string | undefined;
  for (const e of [...head, ...tail]) {
    if (e.isSidechain === true) continue;
    const t = entryTitle(e);
    if (t) {
      title = t.value;
      if (t.kind === "ai") aiTitle = t.value;
      if (t.kind === "custom") customTitle = t.value;
    }
    const m = e.message?.model;
    if (e.type === "assistant" && typeof m === "string" && m && m !== "<synthetic>") model = m;
  }
  if (!firstPrompt && !title) return null;
  return {
    id,
    path: file,
    size,
    mtime: stat.mtime,
    title: title ? truncate(title, 200) : null,
    customTitle: customTitle ? truncate(customTitle, 200) : null,
    aiTitle: aiTitle ? truncate(aiTitle, 200) : null,
    firstPrompt: firstPrompt ? truncate(firstPrompt) : null,
    promptKeys: keys,
    cwd: cwd ?? decodeFolderName(basename(dirname(file))),
    gitBranch: gitBranch ?? null,
    model: model ?? null,
  };
}

/** Like `tryParseTranscript`, but throws for a file that is not a session. */
export function parseTranscript(file: string, stat: { size: number; mtime: number }): ParsedTranscript {
  const r = tryParseTranscript(file, stat);
  if (!r) throw new Error(`not a session: ${file}`);
  return r;
}

export interface TranscriptFile {
  id: string;
  path: string;
  size: number;
  mtime: number;
}

/**
 * `<accountDir>/projects/<folder>/*.jsonl` (no `agent-*`, ids by the session id rule). `projectPaths` restricts to folders equal to or starting with
 * `<encoded path>-` (case-insensitive); `limit` keeps the newest N per folder plus the `keep` ids.
 */
export function listTranscripts(accountDir: string, opts?: { limit?: number; keep?: ReadonlySet<string>; projectPaths?: readonly string[] }): TranscriptFile[] {
  const root = join(accountDir, "projects");
  const prefixes = opts?.projectPaths?.map((p) => encodeFolderName(p).toLowerCase());
  let folders: string[];
  try {
    folders = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
  const out: TranscriptFile[] = [];
  for (const folder of folders) {
    if (prefixes) {
      const lower = folder.toLowerCase();
      if (!prefixes.some((p) => lower === p || lower.startsWith(`${p}-`))) continue;
    }
    let names: string[];
    try {
      names = readdirSync(join(root, folder));
    } catch {
      continue;
    }
    let files: TranscriptFile[] = [];
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      const id = n.slice(0, -6);
      if (!isSessionId(id)) continue;
      const path = join(root, folder, n);
      try {
        const st = statSync(path);
        if (st.isFile()) files.push({ id, path, size: st.size, mtime: st.mtimeMs });
      } catch {
        // vanished
      }
    }
    if (opts?.limit !== undefined) {
      const limit = opts.limit;
      const keep = opts.keep;
      files.sort((a, b) => b.mtime - a.mtime);
      files = files.filter((f, i) => i < limit || keep?.has(f.id));
    }
    out.push(...files);
  }
  return out;
}

/**
 * Duplicate session id across accounts: the entry of the account whose transcript has the newest mtime wins
 * (tie: the active account, then the default). Returns the winning item per id.
 */
export function pickListed<T extends { id: string; account: string; mtime: number }>(rows: readonly T[], prefer: { active?: string; default?: string } = {}): Map<string, T> {
  const rank = (account: string) => (account === prefer.active ? 2 : account === prefer.default ? 1 : 0);
  const best = new Map<string, T>();
  for (const r of rows) {
    const cur = best.get(r.id);
    if (!cur || r.mtime > cur.mtime || (r.mtime === cur.mtime && rank(r.account) > rank(cur.account))) best.set(r.id, r);
  }
  return best;
}

function norm(p: string, ci: boolean): string {
  const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return ci ? s.toLowerCase() : s;
}

/** The registered project whose path equals or contains the cwd (longest wins); returns its `path`, or null. */
export function matchProject(cwd: string, projects: readonly { path: string }[], caseInsensitive = process.platform === "win32"): string | null {
  const c = norm(cwd, caseInsensitive);
  let best: string | null = null;
  let bestLen = -1;
  for (const p of projects) {
    const pp = norm(p.path, caseInsensitive);
    if ((c === pp || c.startsWith(`${pp}/`)) && pp.length > bestLen) {
      best = p.path;
      bestLen = pp.length;
    }
  }
  return best;
}
