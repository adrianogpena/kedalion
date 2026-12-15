/** The file operations of the tree (explorer.md L142-158, L283-295), shared by every mounted tree: one clipboard, one undo stack. */
import type { EditorInfo, FileChange } from "@kedalion/contract/explorer";
import { copyText } from "@kedalion/nocturne/clipboard-copy.js";
import { go } from "../../../ui/src/core/router";
import { notify, type Notify } from "../../../ui/src/core/services";
import type { Association } from "../model/kinds";
import { nodeId } from "../model/tree";
import { createUndoStack, inverseOf, type UndoOp } from "../model/undo";
import { explorerActionStrings as S } from "@kedalion/strings";
import { mountTree, type Tree, type TreeActions, type TreeNode } from "../tree/view";
import type { ExplorerState, FileRef } from "../types";
import { type MenuCommands, menuItems } from "./menu";
import { openMenu } from "./menu-view";
import { archiveStem, baseName, freeFolder, fullPath, join, type Os, osOf, outermost, parentOf, parsePath } from "./paths";

/** Own key: clearing it must not hide the journal and listing errors under `explorer`. */
const ERROR_KEY = "explorer.files";
const SLOW_COPY_MS = 1000;

export interface FileActionsOptions {
  os?: Os;
  progress?: Pick<Notify, "toast" | "dismissToast">;
  /** Resolves false when the clipboard refused. */
  copyText?(text: string): Promise<boolean>;
  /** Brings the Browser view forward after "Open in Kedalion browser"; a pop-out passes its own. */
  showBrowser?(): void;
}

export interface FileActions {
  /** A tree whose keys and menu run these actions; `hooks` are the sidebar's own. */
  mountTree(host: HTMLElement, project: string, hooks?: Pick<TreeActions, "find" | "findClosed">): Tree;
  /** New file or folder at the tree's focused node, for the header buttons. */
  create(tree: Tree, project: string, kind: "file" | "dir"): Promise<void>;
  /** Moves or copies entries of one project into a folder: asks about unsaved changes and taken names, records the undo. Resolves the new paths. */
  transfer(mode: "copy" | "move", project: string, paths: readonly string[], dest: FileRef): Promise<string[]>;
  undo(): Promise<void>;
  openInEditor(editor: EditorInfo["id"], ref: FileRef, line?: number): Promise<void>;
  copyPath(ref: FileRef, full: boolean): Promise<void>;
  openInBrowser(ref: FileRef): Promise<void>;
  /** After a change made elsewhere in the view (an upload): own events dropped, names stale, trees listed again. */
  changed(project: string, changes: FileChange[]): Promise<void>;
  record(op: UndoOp): void;
  dispose(): void;
}

const codeOf = (error: unknown): string | undefined => (error as { code?: string } | undefined)?.code;
const textOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const labelOf = (paths: readonly string[]): string => (paths.length === 1 ? baseName(paths[0]!) : S.items(paths.length));
const resultOf = (op: UndoOp): string => S.done(op.kind, labelOf("paths" in op ? op.paths : op.moves.map((m) => m.to)));

export function createFileActions(state: ExplorerState, opts: FileActionsOptions = {}): FileActions {
  const { deps, workspace } = state;
  const { call, ask } = deps;
  const os = opts.os ?? osOf();
  const progress = opts.progress ?? notify;
  const stack = createUndoStack();
  const mounted = new Set<{ project: string; tree: Tree }>();
  let clip: { mode: "copy" | "cut"; project: string; paths: string[] } | undefined;
  let editors: EditorInfo[] = [];
  let closeMenu: (() => void) | undefined;

  /** Runs one operation; a failure goes to the error bar. */
  async function run(job: () => Promise<unknown>): Promise<void> {
    deps.notify.errorBar(ERROR_KEY, undefined);
    try {
      await job();
    } catch (error) {
      deps.notify.errorBar(ERROR_KEY, textOf(error));
    }
  }

  async function withProgress<T>(key: string, text: string, delay: number, job: () => Promise<T>): Promise<T> {
    const show = () => progress.toast({ key, level: "info", text, progress: {} });
    const timer = delay ? setTimeout(show, delay) : undefined;
    if (!delay) show();
    try {
      return await job();
    } finally {
      clearTimeout(timer);
      progress.dismissToast?.(key);
    }
  }

  async function changed(project: string, changes: FileChange[]): Promise<void> {
    const paths = changes.flatMap((c) => [c.path, c.from, c.to].filter((p) => p !== undefined));
    state.changes.own(project, paths);
    state.names.invalidate(project);
    const dirs = new Set(paths.map(parentOf));
    await Promise.all(
      [...mounted].flatMap(({ project: p, tree }) => {
        if (p !== project) return [];
        tree.data.apply({ project, changes, reload: false });
        // `apply` started the listings; `load` joins them.
        return [...dirs].filter((d) => tree.data.folders.has(d)).map((d) => tree.data.load(d));
      }),
    );
  }

  const treeOf = (project: string): Tree | undefined => [...mounted].find((m) => m.project === project)?.tree;

  // --- create and rename ----------------------------------------------------------------------

  /** A folder whose only child is a folder is joined with it into one row: there is no place for an inline input. */
  async function joined(tree: Tree, dir: string): Promise<boolean> {
    if (!dir || deps.setting<boolean | undefined>("explorer.compactFolders") === false) return false;
    await tree.data.load(dir);
    const entries = tree.data.folders.get(dir);
    return entries?.length === 1 && (entries[0]!.kind === "dir" || entries[0]!.target === "dir");
  }

  /** Asks for a text until `submit` takes it; a returned text is the error. */
  async function prompt(q: { title: string; label: string; ok: string; value?: string }, submit: (value: string) => Promise<string | void>): Promise<void> {
    let value = q.value ?? "";
    let message = "";
    for (;;) {
      const answer = await ask.confirm({ title: q.title, message, ok: q.ok, input: { value, label: q.label } });
      if (!answer.ok) return;
      value = answer.value ?? "";
      const error = await submit(value);
      if (!error) return;
      message = error;
    }
  }

  /** The outermost folder of `path` below `dir` that does not exist yet, else `path`: what an undo removes. */
  async function firstMissing(project: string, dir: string, path: string): Promise<string> {
    const parts = path.slice(dir ? dir.length + 1 : 0).split("/");
    let at = dir;
    for (const part of parts.slice(0, -1)) {
      at = join(at, part);
      try {
        await call("files.stat", { root: project, path: at });
      } catch (error) {
        if (codeOf(error) === "fileNotFound") return at;
        throw error;
      }
    }
    return path;
  }

  /** The second change lists the new entry's own folder when that one is already loaded. */
  const createdAt = (top: string, path: string): FileChange[] => [...new Set([top, path])].map((p) => ({ path: p, kind: "created" }));

  async function create(tree: Tree, project: string, kind: "file" | "dir", node = tree.focused()): Promise<void> {
    if (node?.sealed) return deps.notify.notice(S.readOnly);
    const dir = !node ? "" : node.kind === "file" ? parentOf(node.path) : node.path;
    const label = kind === "file" ? S.newFile : S.newFolder;
    const submit = async (value: string): Promise<string | void> => {
      const typed = parsePath(value);
      if (!typed) return S.nameInvalid;
      const path = join(dir, typed);
      let top: string;
      try {
        top = await firstMissing(project, dir, path);
        state.changes.own(project, [top, path]);
        await call("files.create", { root: project, path, kind });
      } catch (error) {
        return textOf(error);
      }
      stack.push({ kind: "create", project, paths: [top] });
      tree.edit(undefined);
      deps.notify.notice(S.done("create", baseName(path)));
      await changed(project, createdAt(top, path));
      await tree.reveal(path, { focus: true });
      if (kind === "file") workspace.openFile({ project, path });
    };
    if (await joined(tree, dir)) return prompt({ title: label, label: S.newIn(baseName(dir)), ok: label }, submit);
    tree.edit({ under: dir, value: "", label, submit });
  }

  function rename(tree: Tree, node: TreeNode): void {
    const { project, path } = node;
    const name = baseName(path);
    const submit = async (value: string): Promise<string | void> => {
      const next = parsePath(value);
      if (next === name) return;
      if (!next || next.includes("/")) return S.nameInvalid;
      const to = join(parentOf(path), next);
      try {
        state.changes.own(project, [path, to]);
        await call("files.rename", { root: project, path, name: next });
      } catch (error) {
        return textOf(error);
      }
      workspace.moved({ project, path }, { project, path: to });
      stack.push({ kind: "rename", project, moves: [{ from: path, to }] });
      tree.edit(undefined);
      deps.notify.notice(S.renamed(next));
      await changed(project, [{ path: to, kind: "renamed", from: path, to }]);
      await tree.reveal(to, { focus: true });
    };
    // A folder joined into the row of its child has no row of its own to edit.
    const open = state.ui.state.get().expanded[project]?.includes(nodeId(project, path));
    void joined(tree, node.kind === "dir" && open ? path : "").then((inRow) => {
      if (inRow) return prompt({ title: S.menu.rename, label: S.renameLabel(name), ok: S.menu.rename, value: name }, submit);
      tree.edit({ rename: nodeId(project, path), value: name, label: S.renameLabel(name), submit });
      const input = document.activeElement;
      const dot = name.lastIndexOf(".");
      if (input instanceof HTMLInputElement) input.setSelectionRange(0, node.kind === "file" && dot > 0 ? dot : name.length);
    });
  }

  // --- delete and undo ------------------------------------------------------------------------

  /** `confirmDelete` off skips the question, unless unsaved changes would be lost. */
  async function mayDelete(refs: FileRef[], q: { title: string; message: string; ok: string }): Promise<boolean> {
    const dirty = refs.reduce((n, ref) => n + workspace.dirtyUnder(ref), 0);
    if (!dirty && deps.setting<boolean | undefined>("explorer.confirmDelete") === false) return true;
    const message = dirty ? `${q.message} ${S.dirtyLost(dirty)}` : q.message;
    return (await ask.confirm({ ...q, message, danger: true })).ok;
  }

  async function trash(ref: FileRef): Promise<void> {
    state.changes.own(ref.project, [ref.path]);
    await call("files.delete", { root: ref.project, paths: [ref.path] });
    workspace.deleted(ref);
    await changed(ref.project, [{ path: ref.path, kind: "deleted" }]);
  }

  const remove = (node: TreeNode): Promise<void> =>
    run(async () => {
      const ref = { project: node.project, path: node.path };
      const name = baseName(node.path);
      if (!(await mayDelete([ref], { title: S.deleteTitle(name), message: S.deleteBody(os), ok: S.menu.delete }))) return;
      await trash(ref);
      deps.notify.notice(S.deleted(name, os));
    });

  /** Reverts an op that holds one path or one move. */
  async function revert(op: UndoOp): Promise<void> {
    if ("paths" in op) return trash({ project: op.project, path: op.paths[0]! });
    const step = inverseOf(op)[0]!;
    const { from, to } = op.moves[0]!;
    const now = op.toProject ?? op.project;
    state.changes.own(now, [to]);
    state.changes.own(op.project, [from]);
    if (step.route === "files.rename") await call(step.route, step.input);
    else if (step.route === "files.move") await call(step.route, step.input);
    await followed({ project: now, path: to }, { project: op.project, path: from });
  }

  /** Tabs and trees follow an entry from one place to another. */
  async function followed(from: FileRef, to: FileRef): Promise<void> {
    workspace.moved(from, to);
    if (from.project === to.project) return changed(from.project, [{ path: to.path, kind: "renamed", from: from.path, to: to.path }]);
    await Promise.all([changed(from.project, [{ path: from.path, kind: "deleted" }]), changed(to.project, [{ path: to.path, kind: "created" }])]);
  }

  const undo = (): Promise<void> =>
    run(async () => {
      const op = stack.last();
      if (!op) return deps.notify.notice(S.undoNothing);
      stack.take(op);
      let left: UndoOp[];
      if ("paths" in op) {
        const refs = op.paths.map((path) => ({ project: op.project, path }));
        if (!(await mayDelete(refs, { title: S.undoTitle, message: S.undoBody(labelOf(op.paths), os), ok: S.undo }))) return stack.push(op);
        // One call per path: the server deletes one item at a time.
        left = op.paths.map((path) => ({ ...op, paths: [path] }));
      } else left = [...op.moves].reverse().map((move) => ({ ...op, moves: [move] }));
      while (left.length) {
        try {
          await revert(left[0]!);
        } catch (error) {
          // What is gone can never be undone, and kept it would block the older operations.
          if (codeOf(error) === "fileNotFound") left.shift();
          if (left.length) {
            if ("paths" in op) stack.push({ ...op, paths: left.flatMap((o) => ("paths" in o ? o.paths : [])) });
            else stack.push({ ...op, moves: left.flatMap((o) => ("moves" in o ? o.moves : [])).reverse() });
          }
          throw error;
        }
        left.shift();
      }
      deps.notify.notice(S.undone(resultOf(op)));
    });

  // --- copy, cut and paste --------------------------------------------------------------------

  function markCut(): void {
    for (const { project, tree } of mounted) tree.setCut(clip?.mode === "cut" && clip.project === project ? clip.paths : []);
  }

  function stash(mode: "copy" | "cut", nodes: TreeNode[]): void {
    const usable = nodes.filter((n) => n.kind !== "root" && !n.locked);
    if (!usable.length) return deps.notify.notice(nodes.some((n) => n.locked && n.kind !== "root") ? S.readOnly : S.nothingToCopy);
    clip = { mode, project: usable[0]!.project, paths: outermost(usable.map((n) => n.path)) };
    markCut();
    deps.notify.notice(S.stashed(mode, labelOf(clip.paths)));
  }

  async function transfer(mode: "copy" | "move", project: string, paths: readonly string[], dest: FileRef): Promise<{ from: string; to: string }[]> {
    const same = project === dest.project;
    const sources = outermost(paths).filter((p) => mode === "copy" || !same || parentOf(p) !== dest.path);
    if (!sources.length) return [];
    if (mode === "move") {
      const dirty = sources.reduce((n, path) => n + workspace.dirtyUnder({ project, path }), 0);
      if (dirty && !(await ask.confirm({ title: S.dirtyTitle, message: S.dirtyMove(dirty), ok: S.move })).ok) return [];
    }
    const toRoot = same ? {} : { toRoot: dest.project };
    const moves: { from: string; to: string }[] = [];
    let forAll: "keepBoth" | "replace" | undefined;

    /** Undefined: cancelled. */
    async function moveOne(from: string, wanted: string, more: boolean): Promise<string | undefined> {
      const input = { root: project, from, to: wanted, ...toRoot };
      state.changes.own(project, [from]);
      state.changes.own(dest.project, [wanted]);
      try {
        return (await call("files.move", input)).name;
      } catch (error) {
        if (codeOf(error) !== "exists") throw error;
      }
      const target = { project: dest.project, path: wanted };
      let choice = forAll;
      if (!choice) {
        const lost = workspace.dirtyUnder(target);
        const answer = await ask.confirm({
          title: S.existsTitle,
          message: lost ? `${S.existsBody(baseName(wanted))} ${S.replace}: ${S.dirtyLost(lost)}` : S.existsBody(baseName(wanted)),
          ok: S.keepBoth,
          alt: { label: S.replace, danger: true },
        });
        if (!answer.ok) return undefined;
        choice = answer.choice === "alt" ? "replace" : "keepBoth";
        if (more && (await ask.confirm({ title: S.allTitle, message: S.allBody(choice), ok: S.all, cancel: S.onlyThis })).ok) forAll = choice;
      }
      const { name } = await call("files.move", { ...input, onExisting: choice });
      // Its tabs close before the moved file's tabs take the path.
      if (choice === "replace") workspace.deleted(target);
      return name;
    }

    const key = `explorer.copy.${crypto.randomUUID()}`;
    try {
      for (const [index, from] of sources.entries()) {
        const wanted = join(dest.path, baseName(from));
        const name =
          mode === "move"
            ? await moveOne(from, wanted, index < sources.length - 1)
            : (await withProgress(key, S.copying(baseName(from)), SLOW_COPY_MS, () => call("files.copy", { root: project, from, to: wanted, ...toRoot }))).name;
        if (name === undefined) break;
        const to = join(dest.path, name);
        moves.push({ from, to });
        if (mode === "move") await followed({ project, path: from }, { project: dest.project, path: to });
      }
    } finally {
      if (moves.length) {
        const created = moves.map((m) => m.to);
        const op: UndoOp =
          mode === "copy" ? { kind: "copy", project: dest.project, paths: created } : { kind: "move", project, ...(!same && { toProject: dest.project }), moves };
        stack.push(op);
        deps.notify.notice(resultOf(op));
        if (mode === "copy") await changed(dest.project, created.map((path) => ({ path, kind: "created" })));
        await treeOf(dest.project)?.reveal(created.at(-1)!, { focus: true });
      }
    }
    return moves;
  }

  const paste = (dest: FileRef, sealed: boolean): Promise<void> =>
    run(async () => {
      if (sealed) return deps.notify.notice(S.readOnly);
      const from = clip;
      if (!from) return deps.notify.notice(S.nothingToPaste);
      if (from.mode === "copy") return void (await transfer("copy", from.project, from.paths, dest));
      const before = stack.last();
      try {
        await transfer("move", from.project, from.paths, dest);
      } finally {
        // What was moved before a cancel or a failure leaves the clipboard.
        const op = stack.last();
        if (op !== before && op?.kind === "move" && clip === from) {
          const gone = new Set(op.moves.map((m) => m.from));
          const paths = from.paths.filter((p) => !gone.has(p));
          clip = paths.length ? { ...from, paths } : undefined;
          markCut();
        }
      }
    });

  // --- archives -------------------------------------------------------------------------------

  const extract = (node: TreeNode, asks: boolean): Promise<void> =>
    run(async () => {
      const { project, path } = node;
      const dir = parentOf(path);
      const name = baseName(path);
      const { entries } = await call("files.list", { root: project, path: dir, all: true });
      const free = freeFolder(archiveStem(name), entries.map((e) => e.name), os);
      const into = async (to: string): Promise<void> => {
        const top = await firstMissing(project, dir, to);
        const result = await withProgress(`explorer.extract.${project}:${path}`, S.extracting(name), 0, () => call("files.extract", { root: project, path, to }));
        await changed(project, createdAt(top, result.path));
        await treeOf(project)?.reveal(result.path);
        deps.notify.notice(S.extracted(name, result.path));
      };
      if (!asks) return into(join(dir, free));
      let target: string | undefined;
      await prompt({ title: S.extractTo, label: S.extractLabel, ok: S.extract, value: free }, async (value) => {
        target = parsePath(value);
        return target ? undefined : S.nameInvalid;
      });
      if (target) await into(join(dir, target));
    });

  const compress = (nodes: TreeNode[], format: "zip" | "7z"): Promise<void> =>
    run(async () => {
      const { project } = nodes[0]!;
      const dir = parentOf(nodes[0]!.path);
      if (nodes.some((n) => parentOf(n.path) !== dir)) return deps.notify.notice(S.mixedParents);
      const base = nodes.length === 1 ? baseName(nodes[0]!.path) : baseName(dir) || (state.projects.get(project)?.name ?? "");
      const result = await withProgress(`explorer.compress.${crypto.randomUUID()}`, S.compressing(`${base}.${format}`), 0, () =>
        call("files.compress", { root: project, paths: nodes.map((n) => n.path), format }),
      );
      await changed(project, [{ path: result.path, kind: "created" }]);
      await treeOf(project)?.reveal(result.path);
      deps.notify.notice(S.compressed(result.name));
    });

  // --- outside the tree -----------------------------------------------------------------------

  async function loadEditors(): Promise<void> {
    try {
      editors = await call("files.editors.list", {});
    } catch {
      // A missing editor is hidden, never an error (explorer.md L295).
    }
  }

  const openInEditor = (editor: EditorInfo["id"], ref: FileRef, line?: number): Promise<void> =>
    run(() => call("files.editors.open", { editor, root: ref.project, ...(ref.path && { path: ref.path }), ...(line !== undefined && { line }) }));

  const copyPath = (ref: FileRef, full: boolean): Promise<void> =>
    run(async () => {
      const root = state.projects.get(ref.project)?.path ?? "";
      const ok = await (opts.copyText ?? copyText)(full ? fullPath(root, ref.path) : ref.path);
      if (ok) deps.notify.notice(S.copied);
      else deps.notify.errorBar(ERROR_KEY, S.copyFailed);
    });

  const openInBrowser = (ref: FileRef): Promise<void> =>
    run(async () => {
      const dirty = workspace.dirtyUnder(ref) > 0;
      await call("browser.openFile", { root: ref.project, path: ref.path });
      if (dirty) deps.notify.notice(S.openedSaved);
      if (opts.showBrowser) opts.showBrowser();
      else go("browser");
    });

  function commands(tree: Tree): MenuCommands {
    return {
      open: (n, side) => void workspace.openFile({ project: n.project, path: n.path }, side ? { side } : undefined),
      showDiff: (n) => void workspace.open({ kind: "changes", project: n.project, path: n.path }),
      create: (n, kind) => void create(tree, n.project, kind, n),
      copy: (nodes) => stash("copy", nodes),
      cut: (nodes) => stash("cut", nodes),
      paste: (n) => void paste({ project: n.project, path: n.kind === "file" ? parentOf(n.path) : n.path }, n.sealed),
      duplicate: (n) => void run(() => transfer("copy", n.project, [n.path], { project: n.project, path: parentOf(n.path) })),
      rename: (n) => rename(tree, n),
      remove: (n) => void remove(n),
      extract: (n, asks) => void extract(n, asks),
      compress: (nodes, format) => void compress(nodes, format),
      selectForCompare(n) {
        workspace.compareWith.set({ project: n.project, path: n.path });
        deps.notify.notice(S.selected(baseName(n.path)));
      },
      compare: (left, right) =>
        void workspace.open({ kind: "diff", left: { project: left.project, path: left.path }, right: { project: right.project, path: right.path } }),
      copyPath: (n, full) => void copyPath(n, full),
      openTerminal: (n) => void workspace.open({ kind: "terminal", project: n.project, path: n.path }),
      reveal: (n) => void run(() => call("files.reveal", { root: n.project, path: n.path })),
      openInBrowser: (n) => void openInBrowser(n),
      openInEditor: (n, editor) => void openInEditor(editor, n),
      openDefault: (n) => void run(() => call("files.open", { root: n.project, path: n.path })),
    };
  }

  function showMenu(tree: Tree, project: string, nodes: TreeNode[], x: number, y: number): void {
    const root: TreeNode = { id: nodeId(project, ""), project, path: "", kind: "root", sealed: false, locked: true };
    const context = {
      os,
      editors,
      canPaste: !!clip,
      compareWith: workspace.compareWith.get(),
      associations: deps.setting<Association[] | undefined>("explorer.fileAssociations"),
      git: {
        repo: tree.data.branch !== undefined,
        marks: deps.setting<boolean | undefined>("explorer.gitDecorations") === false ? undefined : tree.data.marks.files,
      },
    };
    closeMenu = openMenu(document, S.menu.label, menuItems(nodes.length ? nodes : [root], context, commands(tree)), x, y);
    // An editor picked in Settings meanwhile is there the next time.
    void loadEditors();
  }

  return {
    mountTree(host, project, hooks = {}) {
      const tree: Tree = mountTree(host, state, project, {
        ...hooks,
        rename: (node) => rename(tree, node),
        delete: (node) => void remove(node),
        copy: (nodes) => stash("copy", nodes),
        cut: (nodes) => stash("cut", nodes),
        paste: (dir) => void paste({ project, path: dir }, !!tree.focused()?.sealed),
        undo: () => void undo(),
        menu: (nodes, x, y) => showMenu(tree, project, nodes, x, y),
      });
      const entry = { project, tree };
      mounted.add(entry);
      markCut();
      if (!editors.length) void loadEditors();
      return {
        ...tree,
        destroy() {
          mounted.delete(entry);
          tree.destroy();
        },
      };
    },
    create: (tree, project, kind) => create(tree, project, kind),
    async transfer(mode, project, paths, dest) {
      let moves: { to: string }[] = [];
      await run(async () => {
        moves = await transfer(mode, project, paths, dest);
      });
      return moves.map((m) => m.to);
    },
    undo,
    openInEditor,
    copyPath,
    openInBrowser,
    changed,
    record: (op) => stack.push(op),
    dispose() {
      closeMenu?.();
      mounted.clear();
      clip = undefined;
    },
  };
}
