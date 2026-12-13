/** Wire types of the files, git, explorer and projects routes, as the Explorer view calls them. Types only: web code imports this with `import type`. Sources: `packages/{files,git,explorer}/src`, `packages/core/src/stores.ts`. */

export type TextEncodingId = "utf8" | "utf8bom" | "utf16le" | "utf16be" | "windows1252";
export type Eol = "CRLF" | "LF" | "CR";
export type ListSort = "default" | "mixed" | "filesFirst" | "type" | "modified";

export interface Project {
  /** Also the root id of every `files.*` and `git.*` call. */
  id: string;
  path: string;
  name: string;
  position: number;
}

export interface FsEntry {
  name: string;
  kind: "file" | "dir" | "link";
  size: number;
  mtime: number;
  /** A link whose target is missing. */
  outside?: true;
  target?: "file" | "dir";
  /** A live link out of the root: readable, never written through. */
  external?: true;
  /** Lives below an external link. */
  readOnly?: true;
  excluded?: true;
  hidden?: true;
}
export type Written = FsEntry & { etag: string };

export type ReadResult =
  | { binary: true; size: number; mtime: number }
  | { text: string; encoding: TextEncodingId; eol: Eol; etag: string; hash: string; size: number; mtime: number; truncated: boolean; readOnly?: true };

export interface TailChunk {
  from: number;
  to: number;
  size: number;
  mtime: number;
  text: string;
  partial?: string;
  reset?: true;
}

export interface SqliteContent {
  tables: { name: string; view: boolean }[];
  table: string | null;
  columns: string[];
  rows: (string | number | null)[][];
  total: number;
  offset: number;
}

export interface ArchiveEntry {
  path: string;
  dir: boolean;
  size: number;
  /** Epoch ms, or 0. */
  mtime: number;
  encrypted: boolean;
}

export interface SearchHit {
  path: string;
  kind: "file" | "dir";
  line?: number;
  text?: string;
}

export interface EditorInfo {
  id: "vscode" | "intellij";
  name: string;
  path: string | null;
  custom: boolean;
}

export interface FileChange {
  /** For `renamed` the new path (= `to`). */
  path: string;
  kind: "created" | "changed" | "deleted" | "renamed";
  from?: string;
  to?: string;
}
/** Topic `files.changes`. */
export interface FileBatch {
  project: string;
  changes: FileChange[];
  /** Reload everything loaded; `changes` is empty. Also the first message of a subscription, one per root. */
  overflow?: true;
}

export type GitCode = "M" | "T" | "A" | "D" | "R" | "C" | "U" | "?" | ".";
export interface GitFile {
  path: string;
  origPath?: string;
  index: GitCode;
  worktree: GitCode;
  group: "staged" | "unstaged" | "untracked" | "conflict";
  added?: number;
  removed?: number;
}
export interface GitStatus {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  files: GitFile[];
  inProgress?: string;
  ignored?: string[];
}
export type GitFileContent = { text: string } | { binary: true } | { tooLarge: true } | { missing: true };
export interface GitCommit {
  hash: string;
  short: string;
  author: string;
  date: string;
  refs?: string;
  subject: string;
}
export interface GitBranches {
  head: string;
  branches: { name: string; hash: string; remote: boolean }[];
}

/** One row of the recovery journal. `window` is information only. */
export interface JournalEntry {
  tabId: string;
  window?: string;
  project?: string;
  path?: string;
  untitled?: { lang: string; target?: string };
  baseEtag?: string;
  encoding?: TextEncodingId;
  eol?: Eol;
  draft: string;
  savedAt: number;
}

type Where = { root: string; path: string };
type Ok = { ok: true };

export interface ExplorerRoutes {
  "projects.list": { input: Record<string, never>; reply: { projects: Project[] } };
  "projects.create": { input: { name: string; path: string }; reply: Project };
  "projects.update": { input: { id: string; name?: string; path?: string }; reply: Project };
  "projects.delete": { input: { id: string }; reply: Ok };
  "projects.order": { input: { ids: string[] }; reply: { projects: Project[] } };
  "files.list": { input: Where & { exclude?: string[]; all?: boolean; sort?: ListSort }; reply: { entries: FsEntry[] } };
  "files.stat": { input: Where; reply: Written };
  "files.read": { input: Where; reply: ReadResult };
  "files.tail": { input: Where & { from?: number; max?: number }; reply: TailChunk };
  "files.sqlite": { input: Where & { table?: string; offset?: number }; reply: SqliteContent };
  "files.archive": { input: Where; reply: { entries: ArchiveEntry[]; truncated: boolean } };
  "files.create": { input: Where & { kind: "file" | "dir"; text?: string }; reply: Written };
  "files.write": { input: Where & { text: string; encoding?: TextEncodingId; expected?: { etag: string; hash: string }; unlock?: boolean }; reply: Written };
  "files.rename": { input: Where & { name: string }; reply: Written };
  "files.move": { input: { root: string; from: string; to: string; toRoot?: string; onExisting?: "replace" | "keepBoth" }; reply: Written };
  "files.copy": { input: { root: string; from: string; to: string; toRoot?: string }; reply: Written };
  "files.delete": { input: { root: string; paths: string[] }; reply: Ok };
  "files.saveNew": { input: { text: string; encoding?: TextEncodingId; eol?: Eol; target?: string; path?: string }; reply: { path: string; etag: string } };
  "files.extract": { input: Where & { to: string }; reply: { path: string } };
  "files.compress": { input: { root: string; paths: string[]; format: "zip" | "7z"; name?: string }; reply: { path: string; name: string } };
  "files.reveal": { input: Where; reply: Ok };
  "files.open": { input: Where; reply: Ok };
  "files.downloadTicket": { input: Where; reply: { ticket: string; name: string } };
  "files.viewTicket": { input: Where; reply: { url: string } };
  "files.editors.list": { input: Record<string, never>; reply: EditorInfo[] };
  "files.editors.open": { input: { editor: EditorInfo["id"]; root: string; path?: string; line?: number }; reply: Ok };
  "git.status": { input: { root: string; path?: string; ignored?: boolean }; reply: GitStatus };
  "git.file": { input: Where & { from: "head" | "index" | "commit" | "parent"; commit?: string }; reply: GitFileContent };
  "git.log": { input: Where & { skip?: number; limit?: number }; reply: GitCommit[] };
  "git.branches": { input: { root: string }; reply: GitBranches };
  "explorer.layout.get": { input: Record<string, never>; reply: { json: unknown } };
  "explorer.layout.set": { input: { json: Record<string, unknown> }; reply: Ok };
  "explorer.journal.put": { input: { tabId: string; entry: JournalEntry }; reply: Ok };
  "explorer.journal.delete": { input: { tabId: string }; reply: Ok };
  "explorer.journal.list": { input: Record<string, never>; reply: { entries: JournalEntry[] } };
  "browser.openFile": { input: Where; reply: { tab: string; reuse: boolean } };
}

/** NDJSON stream routes; each line is a `SearchHit`. */
export interface ExplorerStreams {
  "files.search": { input: { root: string; path?: string; q: string; content: boolean; exclude: string[] }; line: SearchHit };
  "files.names": { input: { root: string; path?: string; exclude: string[] }; line: SearchHit };
}
