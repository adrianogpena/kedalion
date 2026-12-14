/** Drag and drop of the trees (explorer.md L149, L154, L156, L304): move or copy rows, OS files in, one file out. */
import type { FsEntry } from "@kedalion/contract/explorer";
import type { FileActions } from "../actions/files";
import { baseName, isUnder, outermost, parentOf } from "../actions/paths";
import { nodeId } from "../model/tree";
import { actionStrings as A } from "../strings/actions";
import { dndStrings as S } from "../strings/dnd";
import type { Tree } from "../tree/view";
import type { ExplorerState, FileRef } from "../types";
import { entriesOf } from "./os-drop";
import { uploadEntries, type UploadOptions } from "./upload";

/** Marks a drag that started in a tree, so a file dragged out and back is not an upload. */
export const DRAG_TYPE = "application/x-kedalion-files";
const HOVER_MS = 500;
/** The server's ticket lives 60 s. */
const TICKET_MS = 50_000;

export interface TreeDnd {
  /** Adds drag and drop to a mounted tree; the returned function removes it. */
  attach(host: HTMLElement, project: string, tree: Tree): () => void;
}

interface Target {
  dir: string;
  /** Read-only: below or at an external link, or a broken link. */
  refused: boolean;
}

const entryAt = (tree: Tree, path: string): FsEntry | undefined => tree.data.folders.get(parentOf(path))?.find((e) => e.name === baseName(path));
const isBroken = (e: FsEntry | undefined): boolean => !!e?.outside || !!e?.readOnly;

/** Never written through: the entry or a folder above it is a link out of the project. */
function isSealed(tree: Tree, path: string): boolean {
  for (let at = path; at; at = parentOf(at)) {
    const e = entryAt(tree, at);
    if (e?.external || isBroken(e)) return true;
  }
  return false;
}

/** One per view: a drag can go from one tree to the other. */
export function createTreeDnd(state: ExplorerState, files: Pick<FileActions, "transfer" | "changed" | "record">, opts: UploadOptions = {}): TreeDnd {
  const { deps } = state;
  let dragged: { project: string; paths: string[] } | undefined;
  let ticket: { id: string; at: number; url?: string } | undefined;

  async function dropRows(from: { project: string; paths: string[] }, dest: FileRef, copy: boolean): Promise<void> {
    const paths = copy || from.project !== dest.project ? from.paths : from.paths.filter((p) => parentOf(p) !== dest.path);
    if (!paths.length) return;
    if (!copy && deps.setting<boolean | undefined>("explorer.confirmDragDrop")) {
      const what = paths.length === 1 ? baseName(paths[0]!) : A.items(paths.length);
      const into = baseName(dest.path) || (state.projects.get(dest.project)?.name ?? "");
      if (!(await deps.ask.confirm({ title: S.moveTitle(paths.length), message: S.moveBody(what, into), ok: A.move })).ok) return;
    }
    await files.transfer(copy ? "copy" : "move", from.project, paths, dest);
  }

  /** Asked on pointer down, to be there at dragstart: the OS fetches the file without the session token. */
  function askTicket(project: string, path: string): void {
    const id = nodeId(project, path);
    if (ticket?.id === id && deps.now() - ticket.at < TICKET_MS) return;
    const mine: typeof ticket = { id, at: deps.now() };
    ticket = mine;
    deps.call("files.downloadTicket", { root: project, path }).then(
      (reply) => {
        mine.url = `application/octet-stream:${reply.name}:${location.origin}/api/fs/download?t=${encodeURIComponent(reply.ticket)}`;
      },
      () => {
        // Without a ticket the file only moves inside the app.
        if (ticket === mine) ticket = undefined;
      },
    );
  }

  /** A ticket is good for one download. */
  function takeTicket(id: string): string | undefined {
    if (ticket?.id !== id || !ticket.url) return undefined;
    const { url, at } = ticket;
    ticket = undefined;
    return deps.now() - at < TICKET_MS ? url : undefined;
  }

  function attach(host: HTMLElement, project: string, tree: Tree): () => void {
    const ctl = new AbortController();
    const on = { signal: ctl.signal };
    let pressed: string | undefined;
    let marked: HTMLElement | undefined;
    let hover: { id: string; timer: ReturnType<typeof setTimeout> } | undefined;

    const rowAt = (e: Event) => (e.target as Element).closest<HTMLElement>(".nc-tree-row");
    const rowOf = (id: string) => [...host.querySelectorAll<HTMLElement>(".nc-tree-row")].find((r) => r.dataset.id === id);
    const pathAt = (e: Event, row: HTMLElement): string =>
      (e.target as Element).closest<HTMLElement>("[data-segment]")?.dataset.segment?.slice(project.length + 1) ?? row.dataset.path!;

    function isFolder(path: string, row: HTMLElement): boolean {
      const entry = entryAt(tree, path);
      return !path || path !== row.dataset.path || (entry ? entry.kind === "dir" || entry.target === "dir" : row.dataset.kind === "dir");
    }

    function targetOf(e: Event): Target {
      const row = rowAt(e);
      if (!row) return { dir: "", refused: false };
      const path = pathAt(e, row);
      return { dir: isFolder(path, row) ? path : parentOf(path), refused: isSealed(tree, path) };
    }

    /** A folder never goes into itself, and a move needs something that is not there yet. */
    function fits(dir: string, copy: boolean): boolean {
      if (!dragged) return false;
      if (dragged.project !== project) return true;
      return !dragged.paths.some((p) => isUnder(dir, p)) && (copy || dragged.paths.some((p) => parentOf(p) !== dir));
    }

    function clear(): void {
      marked?.removeAttribute("data-drop");
      marked = undefined;
      clearTimeout(hover?.timer);
      hover = undefined;
    }

    function point(dir: string): void {
      const id = nodeId(project, dir);
      const row = rowOf(id);
      if (marked !== row) marked?.removeAttribute("data-drop");
      marked = row;
      row?.setAttribute("data-drop", "");
      if (hover?.id === id) return;
      clearTimeout(hover?.timer);
      const timer = setTimeout(() => {
        const now = rowOf(id);
        // The chevron opens a folder without changing the selection.
        if (now?.getAttribute("aria-expanded") === "false") now.querySelector<HTMLElement>(".nc-tree-chev")?.click();
      }, HOVER_MS);
      hover = { id, timer };
    }

    const copies = (e: DragEvent): boolean => e.ctrlKey || e.altKey;
    const kindOf = (e: DragEvent): "rows" | "os" | undefined => {
      const types = e.dataTransfer?.types ?? [];
      return types.includes(DRAG_TYPE) ? "rows" : types.includes("Files") ? "os" : undefined;
    };

    host.addEventListener(
      "pointerdown",
      (e) => {
        const row = rowAt(e);
        pressed = row ? pathAt(e, row) : undefined;
        if (row && pressed && e.button === 0 && !isFolder(pressed, row) && !entryAt(tree, pressed)?.outside) askTicket(project, pressed);
      },
      on,
    );

    host.addEventListener(
      "dragstart",
      (e) => {
        const row = rowAt(e);
        const data = e.dataTransfer;
        if (!row?.dataset.path || !data) return e.preventDefault();
        // The event's target is the whole row; a joined folder is dragged by the name that was pressed.
        const inRow = pressed && [...row.querySelectorAll<HTMLElement>("[data-segment]")].some((s) => s.dataset.segment === nodeId(project, pressed!));
        const path = inRow ? pressed! : row.dataset.path;
        const nodes = tree.selection();
        const all = nodes.some((n) => n.path === path)
          ? nodes.map((n) => ({ path: n.path, locked: n.locked }))
          : [{ path, locked: isBroken(entryAt(tree, path)) }];
        const paths = outermost(all.filter((n) => !n.locked).map((n) => n.path));
        const out = all.length === 1 ? takeTicket(nodeId(project, path)) : undefined;
        if (!paths.length && !out) return e.preventDefault();
        dragged = { project, paths };
        data.effectAllowed = paths.length ? "copyMove" : "copy";
        data.setData(DRAG_TYPE, project);
        data.setData("text/plain", (paths.length ? paths : [path]).join("\n"));
        if (out) data.setData("DownloadURL", out);
        // On the row itself: a redraw can take it out of the tree before the drag ends.
        row.addEventListener("dragend", () => {
          dragged = undefined;
          clear();
        }, { once: true });
      },
      on,
    );

    host.addEventListener(
      "dragover",
      (e) => {
        const kind = kindOf(e);
        if (!kind) return;
        // Also when refused: an OS file that nobody takes would open in place of the app.
        e.preventDefault();
        const { dir, refused } = targetOf(e);
        const copy = kind === "os" || copies(e);
        const ok = !refused && (kind === "os" || (!!dragged?.paths.length && fits(dir, copy)));
        e.dataTransfer!.dropEffect = ok ? (copy ? "copy" : "move") : "none";
        if (ok) point(dir);
        else clear();
      },
      on,
    );

    host.addEventListener(
      "dragleave",
      (e) => {
        if (!host.contains(e.relatedTarget as Node | null)) clear();
      },
      on,
    );

    host.addEventListener(
      "drop",
      (e) => {
        const kind = kindOf(e);
        if (!kind) return;
        e.preventDefault();
        const from = dragged;
        const { dir, refused } = targetOf(e);
        const copy = copies(e);
        const ok = kind === "os" || (!!from?.paths.length && fits(dir, copy));
        dragged = undefined;
        clear();
        if (refused) return deps.notify.notice(A.readOnly);
        if (!ok) return;
        const dest = { project, path: dir };
        if (kind === "rows") return void dropRows(from!, dest, copy);
        const entries = entriesOf(e.dataTransfer!);
        if (!entries.length) return;
        void uploadEntries(state, files, entries, dest, opts).then((paths) => {
          if (paths.length && !ctl.signal.aborted) return tree.reveal(paths.at(-1)!);
        });
      },
      on,
    );

    return () => {
      ctl.abort();
      clear();
      if (dragged?.project === project) dragged = undefined;
    };
  }

  return { attach };
}
