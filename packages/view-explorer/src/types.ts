/** The contract between the Explorer groups. Shared: no group edits it; a signature that does not fit is a blocked finding. */
import type { Eol, FileChange, JournalEntry, Project, SearchHit, TextEncodingId } from "@kedalion/contract/explorer";
import type { Signal } from "../../ui/src/core/signal";
import type { Ask, Notify } from "../../ui/src/core/services";
import type { ExplorerCall, ExplorerStream } from "./api";

export interface FileRef {
  project: string;
  /** Relative to the project, `/`-separated; `""` is the root. */
  path: string;
}

/** explorer.md L169. The stored form of `untitled` has no `text` (L184). */
export type Route =
  | { kind: "welcome" }
  | { kind: "untitled"; lang: string; text?: string; target?: string; saved?: boolean }
  | { kind: "file"; project: string; path: string }
  | { kind: "terminal"; project: string; path: string; session?: string }
  | { kind: "diff"; left: FileRef; right: FileRef }
  | { kind: "changes"; project: string; path: string };

export interface Tab<R> {
  id: string;
  route: R;
  back: R[];
  forward: R[];
  dirty?: boolean;
  /** Absent means pinned. */
  preview?: boolean;
}
export interface Pane<R> {
  id: string;
  tabs: Tab<R>[];
  active: string;
}
export type SplitNode = { pane: string } | { dir: "row" | "column"; children: SplitNode[]; sizes: number[] };
export interface Layout<R> {
  panes: Pane<R>[];
  focused: string;
  tree?: SplitNode;
}
export type CloseMode = "one" | "others" | "right" | "saved" | "all";

/** What every state module gets; tests pass fakes. */
export interface StateDeps {
  call: ExplorerCall;
  stream: ExplorerStream;
  onTopic(name: string, fn: (data: unknown) => void): () => void;
  setting<T>(key: string): T;
  ask: Pick<Ask, "confirm" | "file">;
  notify: Pick<Notify, "notice" | "errorBar">;
  now(): number;
}

// --- g12 ------------------------------------------------------------------------------------

export interface Projects {
  list: Signal<Project[]>;
  /** False until the first list arrived. */
  loaded: Signal<boolean>;
  get(id: string): Project | undefined;
  /** The project (longest root wins) and relative path of an absolute path. */
  locate(abs: string): FileRef | undefined;
  create(name: string, path: string): Promise<Project>;
  update(id: string, patch: { name?: string; path?: string }): Promise<Project>;
  /** The server route only; the dirty-close question is the workspace's. */
  remove(id: string): Promise<void>;
  dispose(): void;
}

/** `ui_state` key `kedalion.explorer.ui` (explorer.md L64). */
export interface ExplorerUi {
  sizes: [number, number];
  collapsed: boolean;
  expanded: Record<string, string[]>;
  trees: string[];
  treeSizes: [number, number];
  sqlSizes: [number, number];
  connections: Record<string, string>;
  markdownMode: Record<string, "rich" | "source">;
  showExcluded: Record<string, boolean>;
}
export interface UiState {
  state: Signal<ExplorerUi>;
  /** Loads once; a failed or invalid value gives the defaults, field by field. */
  load(): Promise<void>;
  patch(p: Partial<ExplorerUi>): void;
  /** Drops `expanded`, `trees`, `connections`, `showExcluded` of a removed project. */
  forget(project: string): void;
  /** Writes a waiting change now. */
  flush(): Promise<void>;
}

// --- g15 ------------------------------------------------------------------------------------

export interface ChangeEvent {
  project: string;
  changes: FileChange[];
  /** Reload everything loaded of this project; `changes` is empty. */
  reload: boolean;
}
export interface Changes {
  on(fn: (e: ChangeEvent) => void): () => void;
  /** The page itself changed these paths: matching changes of the next second are dropped. */
  own(project: string, paths: string[]): void;
  dispose(): void;
}
export interface NameList {
  entries: SearchHit[];
  /** 0 = never loaded. */
  at: number;
  loading: boolean;
  error?: string;
}
export interface NameIndex {
  of(project: string): Signal<NameList>;
  /** Streams the names when older than 30 s, stale or never loaded; a failure keeps the old list. */
  ensure(project: string): Promise<void>;
  /** Marks the list stale, for the page's own file operations: `changes` drops their events. */
  invalidate(project: string): void;
  dispose(): void;
}

// --- g13 ------------------------------------------------------------------------------------

export interface BufferMeta {
  encoding: TextEncodingId;
  eol: Eol;
  size: number;
  mtime: number;
  /** Over 5 MB: opens read-only. */
  truncated: boolean;
  /** The file is read-only on disk: editable, the save offers the unlock. */
  readOnly: boolean;
}
/** `stale`: a save found another version; `changed`: changed on disk under a dirty draft; `deleted`: the file is gone; `readOnly`: the save was refused. */
export type BufferBanner = "stale" | "changed" | "deleted" | "readOnly";
export type SaveResult = { ok: true } | { ok: false; reason: "busy" | "cancelled" | "banner" | "error"; text?: string };

/** The text of one file or untitled tab, shared by every tab that shows it. */
export interface TextBuffer {
  /** `<project>:<path>` or `untitled:<tabId>`. */
  key: Signal<string>;
  ref: Signal<FileRef | undefined>;
  /** Untitled only. */
  untitled: Signal<{ lang: string; target?: string; saved: boolean } | undefined>;
  status: Signal<"loading" | "ready" | "binary" | "error">;
  error: Signal<{ code: string; text: string } | undefined>;
  meta: Signal<BufferMeta | undefined>;
  /** The draft, always with `\n` line ends. */
  text: Signal<string>;
  /** Raised when the text was replaced from outside the editor (load, reload, restore). */
  revision: Signal<number>;
  dirty: Signal<boolean>;
  banner: Signal<BufferBanner | undefined>;
  edit(text: string): void;
  setEncoding(id: TextEncodingId): void;
  setEol(eol: Eol): void;
  setLang(lang: string): void;
  /** Reads again; a dirty buffer asks "Discard changes?" first. Resolves false when declined. */
  reload(): Promise<boolean>;
  /** `overwrite` writes past a stale or changed file, `unlock` clears read-only, `recreate` writes a deleted file (the caller asked). An untitled buffer without a target opens the save dialog. */
  save(opts?: { overwrite?: boolean; unlock?: boolean; recreate?: boolean }): Promise<SaveResult>;
}
export interface Buffers {
  /** The shared buffer of a file; the first call loads it. `holder` is the tab id. */
  open(ref: FileRef, holder: string): TextBuffer;
  openUntitled(tabId: string, init: { lang: string; text?: string; target?: string; saved?: boolean }): TextBuffer;
  /** The buffer a tab holds. */
  of(tabId: string): TextBuffer | undefined;
  holders(b: TextBuffer): string[];
  /** The tab no longer shows it; the last holder drops the buffer and its journal row. */
  release(tabId: string): void;
  /** Rename or move: every buffer at or under `from` follows. */
  moved(from: FileRef, to: FileRef): void;
  /** Auto-save `onFocusChange`: a tab (or with no id the window) lost focus. */
  blurred(tabId?: string): void;
  counts(): { unsaved: number; untitled: number };
  /** Journal rows no tab has reopened. */
  recovered: Signal<JournalEntry[]>;
  loadJournal(): Promise<void>;
  /** Opens a recovered row into the tab, dirty; removes it from `recovered`. */
  restore(entry: JournalEntry, tabId: string): TextBuffer;
  discardRecovered(tabId: string): Promise<void>;
  /** Sends changed drafts now; with `discard` deletes the rows of the open buffers and stops journaling. */
  flush(opts?: { discard?: boolean }): Promise<void>;
  /** A file was saved under a new place: the workspace rewrites the tab's route. */
  onSavedAs(fn: (tabId: string, target: string, ref: FileRef | undefined) => void): () => void;
  dispose(): void;
}

// --- g14 ------------------------------------------------------------------------------------

export interface OpenOptions {
  preview?: boolean;
  /** Open in the pane to the right. */
  side?: boolean;
  /** 1-based; waits in `pendingLine` until the tab's editor takes it. */
  line?: number;
}
export interface Workspace {
  layout: Signal<Layout<Route>>;
  /** Pane id shown alone. */
  maximized: Signal<string | undefined>;
  compareWith: Signal<FileRef | undefined>;
  activeRoute(): Route | undefined;
  openFile(ref: FileRef, opts?: OpenOptions): string;
  /** Diff and changes reuse the one diff tab; others follow the blank rule. Returns the tab id. */
  open(route: Route, opts?: OpenOptions): string;
  takeLine(tabId: string): number | undefined;
  /** Every layout edit of model/layout.ts goes through here. */
  update(fn: (l: Layout<Route>) => Layout<Route>): void;
  /** Asks once for the dirty ones. False: cancelled or a save failed, nothing closed. */
  close(tabId: string, mode?: CloseMode): Promise<boolean>;
  closeWhere(test: (r: Route) => boolean, opts?: { ask?: boolean }): Promise<boolean>;
  moved(from: FileRef, to: FileRef): void;
  deleted(ref: FileRef): void;
  /** Dirty file tabs at or under a path. */
  dirtyUnder(ref: FileRef): number;
  saveAll(): Promise<boolean>;
  /** Extra question before a tab kind closes (terminal tabs, P4c-2b). Resolves false to cancel. */
  addCloseGuard(fn: (routes: Route[]) => Promise<boolean>): () => void;
  dispose(): void;
}

// --- g16 ------------------------------------------------------------------------------------

/** The whole state of one mounted Explorer view. */
export interface ExplorerState {
  deps: StateDeps;
  projects: Projects;
  ui: UiState;
  changes: Changes;
  names: NameIndex;
  buffers: Buffers;
  workspace: Workspace;
  /** Projects, ui state, layout and journal are loaded and the tabs restored. */
  ready: Promise<void>;
  /** Removes a project after the dirty-close question of its tabs. */
  removeProject(id: string): Promise<boolean>;
  /** Journal, layout and ui state written now (`ui.flush`). */
  flush(opts?: { discard?: boolean }): Promise<void>;
  dispose(): void;
}
