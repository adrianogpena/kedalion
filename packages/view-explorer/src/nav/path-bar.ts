/** The path bar above a file tab (explorer.md L195): the root and the segments, each opening its folder's list. */
import { breadcrumb } from "@kedalion/nocturne/breadcrumb.js";
import type { ListSort } from "../../../contract/src/explorer";
import { effect, signal } from "../../../ui/src/core/signal";
import { baseName, parentOf } from "../actions/paths";
import type { MenuEntry } from "../actions/menu";
import { openMenu } from "../actions/menu-view";
import { fileIcon, folderIcon } from "../model/icons";
import type { PaneHeader } from "../panes";
import { explorerNavStrings as S } from "@kedalion/strings";
import type { ExplorerState, FileRef, Route, Tab } from "../types";
import "./nav.css";

export const TICKETS_ROOT = "kedalion-tickets";

export const rootName = (state: Pick<ExplorerState, "projects">, project: string): string =>
  state.projects.get(project)?.name ?? (project === TICKETS_ROOT ? S.tickets : project);

export interface PathBarOptions {
  /** A folder was picked: show it in the tree. */
  reveal(ref: FileRef): void;
}

/** `PanesOptions.header`. */
export function createPathBar(state: ExplorerState, opts: PathBarOptions): (host: HTMLElement) => PaneHeader {
  const { deps, ui, workspace } = state;

  return (host) => {
    const doc = host.ownerDocument;
    const nav = doc.createElement("nav");
    nav.className = "nc-crumb ex-crumbs";
    nav.setAttribute("aria-label", S.path);
    nav.hidden = true;
    const ol = doc.createElement("ol");
    nav.append(ol);
    host.append(nav);

    const shown = signal<Tab<Route> | undefined>(undefined);
    /** The path of each segment; the first is the root. */
    let paths: string[] = [""];
    let file: FileRef | undefined;
    let asked = 0;
    let closeMenu = () => {};

    const bar = breadcrumb(ol, { onPick: (i: number, el: HTMLElement) => void pick(i, el) }) as { set(items: Array<{ label: string }>): void };

    async function pick(i: number, el: HTMLElement): Promise<void> {
      const ref = file;
      const at = paths[i];
      if (!ref || at === undefined) return;
      // The file's own segment lists its folder.
      const dir = i === paths.length - 1 && i > 0 ? parentOf(at) : at;
      const mine = ++asked;
      closeMenu();
      let entries;
      try {
        ({ entries } = await deps.call("files.list", {
          root: ref.project,
          path: dir,
          exclude: deps.setting<string[] | undefined>("explorer.exclude") ?? [],
          all: ui.state.get().showExcluded[ref.project] ?? deps.setting<boolean | undefined>("explorer.showHidden") ?? false,
          sort: deps.setting<ListSort | undefined>("explorer.sortOrder") ?? "default",
        }));
      } catch (error) {
        deps.notify.errorBar("explorer", error instanceof Error ? error.message : String(error));
        return;
      }
      if (mine !== asked || file !== ref || !el.isConnected) return;
      const items: MenuEntry[] = entries.map((e) => {
        const path = dir ? `${dir}/${e.name}` : e.name;
        const folder = e.kind === "dir" || e.target === "dir";
        return {
          label: folder ? `${e.name}/` : e.name,
          icon: folder ? folderIcon(e.name) : fileIcon(e.name, e.kind),
          disabled: !!e.outside,
          run: () => (folder ? opts.reveal({ project: ref.project, path }) : void workspace.openFile({ project: ref.project, path })),
        };
      });
      if (!items.length) items.push({ label: S.emptyFolder, disabled: true, run: () => {} });
      const r = el.getBoundingClientRect();
      closeMenu = openMenu(doc, S.folder(dir ? baseName(dir) : rootName(state, ref.project)), items, r.left, r.bottom);
    }

    const off = effect(() => {
      const route = shown.get()?.route;
      state.projects.list.get();
      const on = deps.setting<boolean | undefined>("explorer.breadcrumbs") !== false && route?.kind === "file";
      nav.hidden = !on;
      file = on && route?.kind === "file" ? { project: route.project, path: route.path } : undefined;
      if (!file) return closeMenu();
      const parts = file.path.split("/").filter(Boolean);
      paths = ["", ...parts.map((_, i) => parts.slice(0, i + 1).join("/"))];
      bar.set([{ label: rootName(state, file.project) }, ...parts.map((label) => ({ label }))]);
    });

    return {
      show: (tab) => shown.set(tab),
      destroy() {
        off();
        asked++;
        closeMenu();
        nav.remove();
      },
    };
  };
}

/** `explorer.focusBreadcrumbs`: the path bar of the focused pane under `root`. */
export function focusPathBar(root: ParentNode): void {
  root.querySelector<HTMLElement>('.ex-pane[data-focused] .ex-crumbs:not([hidden]) .nc-crumb-seg[tabindex="0"]')?.focus();
}
