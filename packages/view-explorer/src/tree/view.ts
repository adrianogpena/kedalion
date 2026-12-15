/** The file tree of one project on Nocturne's `virtualTree` (explorer.md L142-164). */
import type { FsEntry, ListSort } from "@kedalion/contract/explorer";
import { virtualTree } from "@kedalion/nocturne/tree-view.js";
import { effect, signal, type Signal } from "../../../ui/src/core/signal";
import { findInTree, type FindResult, MAX_FORCED_OPEN } from "../model/find";
import { FileNesting, NESTING_DEFAULTS, type NestingPatterns } from "../model/nesting";
import { buildRows, locate, nodeId, type TreeRow } from "../model/tree";
import { explorerTreeStrings as S } from "@kedalion/strings";
import type { ExplorerState, FileRef } from "../types";
import { createTreeData, type TreeData } from "./data";
import { renderRow } from "./row";
import "./tree.css";

const ROW_PX = 26;

export interface TreeNode extends FileRef {
  id: string;
  /** `root` is the project row. */
  kind: "root" | "file" | "dir";
  entry?: FsEntry;
  sealed: boolean;
  locked: boolean;
}

/** The file operations the tree asks for; a missing one makes its key do nothing. */
export interface TreeActions {
  rename?(node: TreeNode): void;
  delete?(node: TreeNode): void;
  copy?(nodes: TreeNode[]): void;
  cut?(nodes: TreeNode[]): void;
  paste?(dir: string): void;
  undo?(): void;
  find?(): void;
  findClosed?(): void;
  menu?(nodes: TreeNode[], x: number, y: number): void;
}

/** An inline name input: over the row `rename`, or as the first row of the folder `under` (a path). */
export interface TreeEdit {
  rename?: string;
  under?: string;
  value: string;
  label: string;
  /** A returned text is shown as the error and the input stays. */
  submit(value: string): Promise<string | void>;
}

export interface FindStatus {
  /** 0-based; -1 without a match. */
  index: number;
  total: number;
  capped: boolean;
}

export interface Tree {
  data: TreeData;
  find: Signal<FindStatus | undefined>;
  selection(): TreeNode[];
  focused(): TreeNode | undefined;
  /** Where New and Paste go: the focused folder, the folder of the focused file, or the root. */
  targetDir(): string;
  reload(dir: string): Promise<void>;
  setCut(paths: string[]): void;
  collapseAll(): void;
  setShowExcluded(on: boolean): void;
  /** `open` also expands the entry, for a folder. */
  reveal(path: string, opts?: { focus?: boolean; open?: boolean }): Promise<void>;
  setFind(query: string, filter: boolean): Promise<void>;
  stepFind(delta: number): Promise<void>;
  edit(edit: TreeEdit | undefined): void;
  focus(): void;
  /** Resolves when the folders open at this moment are listed. */
  settled(): Promise<void>;
  destroy(): void;
}

interface Item {
  id: string;
  level: number;
  label?: string;
  expanded?: boolean;
  segments?: string[];
  setsize?: number;
  posinset?: number;
  plain?: boolean;
  row?: TreeRow;
  note?: "loading" | "empty" | "edit";
}

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const nameOfPath = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const join = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);
const isDir = (e: FsEntry): boolean => e.kind === "dir" || e.target === "dir";
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function mountTree(host: HTMLElement, state: ExplorerState, project: string, actions: TreeActions = {}): Tree {
  const { deps, ui, workspace } = state;
  const doc = host.ownerDocument;
  const selected = new Set<string>();
  const rootId = nodeId(project, "");
  const find = signal<FindStatus | undefined>(undefined);
  let expanded = new Set<string>([rootId]);
  let rows: TreeRow[] = [];
  let cut = new Set<string>();
  let query = "";
  let filter = true;
  let found: FindResult | undefined;
  let editing: TreeEdit | undefined;
  let listKey = "";
  let viewKey = "";
  let loaded = false;
  let queued = false;
  let dead = false;
  let loads: Promise<void>[] = [];
  let gitDone = Promise.resolve();
  let stopNames: (() => void) | undefined;

  const flag = (key: string, fallback: boolean): boolean => deps.setting<boolean | undefined>(key) ?? fallback;
  const showExcluded = () => ui.state.get().showExcluded[project] ?? flag("explorer.showHidden", false);
  const listOptions = () => ({
    exclude: deps.setting<string[] | undefined>("explorer.exclude") ?? [],
    all: showExcluded(),
    sort: deps.setting<ListSort | undefined>("explorer.sortOrder") ?? "default",
  });
  const nesting = (): NestingPatterns | undefined =>
    flag("explorer.fileNesting", false) ? (deps.setting<NestingPatterns | undefined>("explorer.nestingPatterns") ?? NESTING_DEFAULTS) : undefined;
  const rootName = () => state.projects.get(project)?.name ?? "";

  const data = createTreeData(deps, project, listOptions, () => schedule());

  const probe = doc.createElement("div");
  probe.className = "nc-tree-row";
  host.append(probe);
  const rowHeight = probe.getBoundingClientRect().height || ROW_PX;

  const list = virtualTree(host, { rowHeight, selected, render: renderItem, onKeyRow });
  host.classList.add("ex-tree-body");
  host.setAttribute("aria-label", S.label(rootName()));

  function renderItem(item: Item): HTMLElement {
    if (item.note === "edit") return renderEdit(editing!);
    if (item.note) {
      const el = doc.createElement("div");
      el.className = "ex-rowload";
      if (item.note === "loading") {
        const spin = doc.createElement("span");
        spin.className = "nc-spin";
        el.append(spin, S.loading);
      } else el.append(S.empty);
      return el;
    }
    return renderRow(doc, item.row!, {
      rootName: rootName(),
      branch: data.branch,
      marks: data.marks,
      find: found,
      cut,
      childFiles: (path) => data.folders.get(path)?.filter((c) => !isDir(c)).map((c) => c.name),
    });
  }

  function renderEdit(edit: TreeEdit): HTMLElement {
    const el = doc.createElement("div");
    el.className = "nc-tree-new";
    const input = doc.createElement("input");
    input.className = "nc-input";
    input.value = edit.value;
    input.setAttribute("aria-label", edit.label);
    const error = doc.createElement("small");
    error.className = "ex-err";
    let busy = false;
    input.addEventListener("input", () => (error.textContent = ""));
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") return close(true);
      if (e.key !== "Enter" || busy) return;
      e.preventDefault();
      busy = true;
      void edit.submit(input.value).then((text) => {
        busy = false;
        if (editing !== edit) return;
        if (text) error.textContent = text;
        else close(true);
      });
    });
    input.addEventListener("blur", () => {
      if (!busy && input.isConnected) close(false);
    });
    const close = (refocus: boolean) => {
      if (editing !== edit) return;
      editing = undefined;
      refresh();
      if (refocus) list.focus(edit.rename ?? nodeId(project, edit.under ?? ""));
    };
    el.append(input, error);
    return el;
  }

  /** The index entries standing in for the folders the find filter opens before they are listed. */
  function foldersFor(result: FindResult | undefined): Map<string, FsEntry[]> {
    const folders = new Map(data.folders);
    for (const path of data.failed) if (!folders.has(path)) folders.set(path, []);
    if (!result || !filter) return folders;
    const missing = new Map<string, Map<string, FsEntry>>();
    for (const hit of state.names.of(project).get().entries) {
      if (!result.matches.has(hit.path)) continue;
      let kind: "file" | "dir" = hit.kind;
      for (let path = hit.path; path; path = parentOf(path), kind = "dir") {
        const dir = parentOf(path);
        if (data.folders.has(dir)) continue;
        let in_ = missing.get(dir);
        if (!in_) missing.set(dir, (in_ = new Map()));
        const name = nameOfPath(path);
        in_.set(name, { name, kind, size: 0, mtime: 0 });
      }
    }
    for (const [dir, entries] of missing) {
      folders.set(dir, [...entries.values()].sort((a, b) => Number(isDir(b)) - Number(isDir(a)) || collator.compare(a.name, b.name)));
    }
    return folders;
  }

  function build(): TreeRow[] {
    const only =
      found && filter
        ? {
            ids: new Set([...found.matches.keys()].map((p) => nodeId(project, p))),
            open: new Set([...found.open].map((p) => nodeId(project, p))),
          }
        : undefined;
    return buildRows({
      project,
      rootName: rootName(),
      folders: foldersFor(found),
      expanded,
      compact: !only && flag("explorer.compactFolders", true),
      nesting: nesting(),
      only,
    });
  }

  function refresh(): void {
    if (dead || !loaded) return;
    rows = build();
    const items: Item[] = [];
    const note = (id: string, level: number, kind: "loading" | "empty"): Item => ({ id, level, plain: true, note: kind });
    for (const row of rows) {
      const level = row.depth + 1;
      if (editing?.rename === row.id) items.push({ id: `${project}#edit`, level, plain: true, note: "edit" });
      else {
        items.push({
          id: row.id,
          level,
          row,
          label: row.entry?.name ?? rootName(),
          segments: row.segments?.map((s) => s.id),
          expanded: row.kind === "dir" || row.hasChildren ? row.open : undefined,
          posinset: row.posinset,
          setsize: row.setsize,
        });
      }
      if (editing && editing.under === row.path && row.kind === "dir") items.push({ id: `${project}#edit`, level: level + 1, plain: true, note: "edit" });
      if (row.loading) items.push(note(`${row.id}#loading`, level + 1, "loading"));
    }
    if (rows.length === 1 && rows[0]!.open && data.folders.get("")?.length === 0) items.push(note(`${project}#empty`, 2, "empty"));
    const visible = new Set(rows.flatMap((r) => r.segments?.map((s) => s.id) ?? [r.id]));
    for (const id of selected) if (!visible.has(id)) selected.delete(id);
    list.set(items);
    loads = rows.filter((r) => r.loading && !data.failed.has(r.path)).map((r) => data.load(r.path));
  }

  function schedule(): void {
    if (queued || dead) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      refresh();
    });
  }

  function persist(): void {
    ui.patch({ expanded: { ...ui.state.get().expanded, [project]: [...expanded] } });
  }

  function setOpen(row: TreeRow, open: boolean): void {
    if (row.kind !== "dir" && !row.hasChildren) return;
    if (open) {
      expanded.add(row.id);
      data.retry(row.path);
    } else expanded.delete(row.id);
    persist();
    refresh();
  }

  function rowOf(id: string): TreeRow | undefined {
    const at = locate(rows, id);
    return at && rows[at.index];
  }

  function nodeOf(id: string): TreeNode | undefined {
    const row = rowOf(id);
    if (!row) return undefined;
    const path = id.slice(project.length + 1);
    if (row.id !== id) {
      const entry = data.folders.get(parentOf(path))?.find((c) => c.name === nameOfPath(path));
      return { id, project, path, kind: "dir", entry, sealed: row.sealed, locked: false };
    }
    return { id, project, path, kind: row.entry ? row.kind : "root", entry: row.entry, sealed: row.sealed, locked: row.locked };
  }

  const selection = (): TreeNode[] => [...selected].flatMap((id) => nodeOf(id) ?? []);
  const focused = (): TreeNode | undefined => {
    const id = list.focusedId() as string | null;
    return id ? nodeOf(id) : undefined;
  };
  const targetDir = (): string => {
    const node = focused();
    if (!node) return "";
    return node.kind === "file" ? parentOf(node.path) : node.path;
  };

  function open(node: TreeNode, opts: { preview?: boolean; side?: boolean }): void {
    if (node.entry?.outside) deps.notify.notice(S.brokenLink);
    else workspace.openFile({ project, path: node.path }, opts);
  }

  /** A single click on a file: the changes of it beside a diff tab, else the preview. */
  function clickFile(node: TreeNode): void {
    const active = workspace.activeRoute()?.kind;
    if ((active === "diff" || active === "changes") && !node.sealed && data.marks.files.has(node.path)) {
      workspace.open({ kind: "changes", project, path: node.path });
    } else if (flag("explorer.previewTabs", true)) open(node, { preview: true });
  }

  function onKeyRow(e: KeyboardEvent, item: Item, id: string): boolean {
    const row = item.row!;
    const node = nodeOf(id);
    if (!node) return false;
    if (e.ctrlKey) {
      if (e.shiftKey) return false;
      switch (e.key.toLowerCase()) {
        case "c": actions.copy?.(selection()); return !!actions.copy;
        case "x": actions.cut?.(selection()); return !!actions.cut;
        case "v": actions.paste?.(targetDir()); return !!actions.paste;
        case "z": actions.undo?.(); return !!actions.undo;
        case "f": actions.find?.(); return !!actions.find;
        case "enter": if (node.kind === "file") open(node, { side: true }); return true;
        default: return false;
      }
    }
    switch (e.key) {
      case "Enter":
        if (node.kind === "file") open(node, { preview: false });
        else setOpen(row, !row.open);
        return true;
      case "F2":
        if (node.kind === "root") return true;
        if (node.locked || node.sealed) deps.notify.notice(S.readOnly);
        else actions.rename?.(node);
        return true;
      case "Delete":
        if (selected.size > 1) deps.notify.notice(S.multiDelete);
        else if (node.kind !== "root") {
          if (node.locked) deps.notify.notice(S.readOnly);
          else actions.delete?.(node);
        }
        return true;
      case "Escape":
        if (!query) return false;
        void setFind("", filter);
        actions.findClosed?.();
        return true;
      case "ArrowRight":
        if (e.shiftKey || item.expanded !== false) return false;
        setOpen(row, true);
        return true;
      case "ArrowLeft":
        if (e.shiftKey || item.expanded !== true) return false;
        setOpen(row, false);
        return true;
      default:
        return false;
    }
  }

  const rowElement = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>(".nc-tree-row");
  const ctl = new AbortController();
  const on = { signal: ctl.signal };

  // Registered after virtualTree's own listener, which has set the selection and the focus.
  host.addEventListener(
    "click",
    (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("input")) return;
      const el = rowElement(e);
      if (!el) {
        selected.clear();
        list.update();
        return;
      }
      const row = rowOf(el.dataset.id!);
      if (!row) return;
      if (target.closest(".nc-tree-chev")) return setOpen(row, !row.open);
      if (e.ctrlKey || e.metaKey || e.shiftKey || target.closest("[data-segment]")) return;
      const node = nodeOf(row.id)!;
      if (node.kind === "file") clickFile(node);
      else setOpen(row, !row.open);
    },
    on,
  );
  host.addEventListener(
    "dblclick",
    (e) => {
      const el = rowElement(e);
      const node = el && nodeOf(el.dataset.id!);
      if (node?.kind === "file") open(node, { preview: false });
    },
    on,
  );
  host.addEventListener(
    "contextmenu",
    (e) => {
      if (!actions.menu) return;
      e.preventDefault();
      const el = rowElement(e);
      const id = (e.target as HTMLElement).closest<HTMLElement>("[data-segment]")?.dataset.segment ?? el?.dataset.id;
      if (id) {
        if (!selected.has(id)) {
          selected.clear();
          selected.add(id);
        }
        list.focus(id);
        list.update();
      }
      actions.menu(selection(), e.clientX, e.clientY);
    },
    on,
  );

  async function reveal(path: string, opts: { focus?: boolean; open?: boolean } = {}): Promise<void> {
    await ready;
    expanded.add(rootId);
    await data.load("");
    const parts = path.split("/").filter(Boolean);
    let dir = "";
    for (const part of parts.slice(0, -1)) {
      dir = join(dir, part);
      expanded.add(nodeId(project, dir));
      await data.load(dir);
    }
    const patterns = nesting();
    const name = parts.at(-1);
    if (patterns && name) {
      const files = (data.folders.get(dir) ?? []).filter((c) => !isDir(c)).map((c) => c.name);
      for (const [parent, children] of new FileNesting(patterns).nest(files, dir ? nameOfPath(dir) : rootName())) {
        if (children.has(name)) expanded.add(nodeId(project, join(dir, parent)));
      }
    }
    if (opts.open && parts.length) {
      expanded.add(nodeId(project, parts.join("/")));
      await data.load(parts.join("/"));
    }
    if (dead) return;
    persist();
    refresh();
    const id = nodeId(project, parts.join("/"));
    if (!rowOf(id)) return;
    selected.clear();
    selected.add(id);
    if (opts.focus) list.focus(id);
    else {
      list.update();
      list.scrollTo(id);
    }
  }

  function search(): void {
    found = query ? findInTree(query, state.names.of(project).get().entries) : undefined;
    const total = found?.order.length ?? 0;
    const index = total ? Math.min(Math.max(0, find.get()?.index ?? 0), total - 1) : -1;
    find.set(found && { index, total, capped: found.open.size >= MAX_FORCED_OPEN });
    refresh();
  }

  async function setFind(next: string, only: boolean): Promise<void> {
    const same = next.trim() === query;
    query = next.trim();
    filter = only;
    if (!same) find.set(undefined);
    if (!query) {
      stopNames?.();
      stopNames = undefined;
      search();
      return;
    }
    stopNames ??= state.names.of(project).subscribe(() => search());
    await state.names.ensure(project);
    if (!dead) search();
  }

  async function stepFind(delta: number): Promise<void> {
    const status = find.get();
    if (!found || !status?.total) return;
    const index = (status.index + delta + status.total) % status.total;
    find.set({ ...status, index });
    await reveal(found.order[index]!);
  }

  const ready = Promise.all([ui.load(), state.projects.loaded.get()]).then(() => {
    if (dead) return;
    const stored = ui.state.get().expanded[project];
    if (stored) expanded = new Set(stored);
    loaded = true;
    refresh();
    gitDone = data.git();
  });

  // Settings and the shared state: a new listing for what `files.list` takes, else a redraw.
  const stop = effect(() => {
    const options = listOptions();
    const nextList = JSON.stringify(options);
    const nextView = JSON.stringify([
      flag("explorer.compactFolders", true),
      nesting(),
      flag("explorer.gitDecorations", true),
      state.projects.list.get().find((p) => p.id === project)?.name,
    ]);
    const relist = !!listKey && listKey !== nextList;
    const redraw = !!viewKey && viewKey !== nextView;
    listKey = nextList;
    viewKey = nextView;
    if (!relist && !redraw) return;
    queueMicrotask(() => {
      if (dead) return;
      if (relist) void data.reloadAll();
      if (redraw) {
        host.setAttribute("aria-label", S.label(rootName()));
        void data.git();
        refresh();
      }
    });
  });
  const offChanges = state.changes.on((e) => data.apply(e));

  return {
    data,
    find,
    selection,
    focused,
    targetDir,
    reload: (dir) => data.load(dir, true),
    setCut(paths) {
      cut = new Set(paths.map((p) => nodeId(project, p)));
      list.update();
    },
    collapseAll() {
      if ([...expanded].some((id) => id !== rootId)) expanded = new Set([rootId]);
      else for (const path of data.folders.keys()) expanded.add(nodeId(project, path));
      persist();
      refresh();
    },
    setShowExcluded(on) {
      ui.patch({ showExcluded: { ...ui.state.get().showExcluded, [project]: on } });
    },
    reveal,
    setFind,
    stepFind,
    edit(edit) {
      editing = edit;
      if (edit?.under !== undefined) {
        expanded.add(rootId);
        expanded.add(nodeId(project, edit.under));
        persist();
      }
      refresh();
      if (!edit) return;
      // The cached input of an earlier edit is replaced.
      list.update([`${project}#edit`]);
      list.focus(`${project}#edit`);
    },
    focus() {
      const id = (list.focusedId() as string | null) ?? rootId;
      list.focus(id);
    },
    async settled() {
      await ready;
      let waiting: Promise<void>[];
      do {
        waiting = loads;
        await Promise.all([...waiting, gitDone]);
        await new Promise<void>((resolve) => queueMicrotask(resolve));
      } while (waiting !== loads && loads.length);
    },
    destroy() {
      dead = true;
      ctl.abort();
      stop();
      offChanges();
      stopNames?.();
      data.dispose();
      list.destroy();
      host.classList.remove("ex-tree-body");
    },
  };
}
