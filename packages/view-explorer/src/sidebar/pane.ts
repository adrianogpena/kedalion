/** One tree of the sidebar: header, find bar (explorer.md L158) and the mounted file tree. */
import type { Project } from "@kedalion/contract/explorer";
import { html } from "@kedalion/nocturne/escaping.js";
import type { MenuEntry } from "../actions/menu";
import { openMenu } from "../actions/menu-view";
import type { FileActions } from "../actions/files";
import type { TreeDnd } from "../dnd/tree-dnd";
import { MAX_FORCED_OPEN } from "../model/find";
import { nodeId } from "../model/tree";
import { explorerSidebarStrings as S } from "@kedalion/strings";
import type { Tree } from "../tree/view";
import type { ExplorerState } from "../types";
import { icon } from "./picker";

export interface PaneActions {
  files: Pick<FileActions, "mountTree" | "create">;
  dnd: Pick<TreeDnd, "attach">;
  openPicker(anchor: HTMLElement, project: Project): void;
  goToFile(): void;
  /** Without it the menu has no "Search in files". */
  search?(project: string): void;
}

export interface PaneView {
  /** The active tab is a file of a listed project. */
  canGoToFile: boolean;
  openSecond?(): void;
  /** Only while two trees are open. */
  close?(): void;
}

export interface TreePane {
  readonly project: Project | undefined;
  readonly tree: Tree | undefined;
  /** Mounts the tree of another project (or of another folder) and redraws the header. */
  show(project: Project | undefined, view: PaneView): void;
  openFind(): void;
  closeFind(refocus?: boolean): void;
  finding(): boolean;
  /** Shows an element in place of the tree; undefined brings the tree back. */
  cover(panel?: HTMLElement): void;
  destroy(): void;
}

export function createPane(host: HTMLElement, state: ExplorerState, actions: PaneActions): TreePane {
  const doc = host.ownerDocument;
  const { ui, names, deps } = state;
  const button = (act: string, name: string, label: string, extra: unknown = "") =>
    html`<button class="nc-btn" data-size="sm" data-variant="quiet" data-icon type="button" data-act="${act}" title="${label}" aria-label="${label}" ${extra}>${icon(name)}</button>`;

  const root = doc.createElement("section");
  root.className = "ex-tree";
  root.innerHTML = String(html`<div class="ex-tree-head">
      <button class="ex-pick" type="button" data-act="pick" aria-label="${S.switchProject}" aria-haspopup="menu" aria-expanded="false">${icon("folder")}<span class="nc-trunc"></span>${icon("chevron-down")}</button>
      ${button("newfile", "file-plus", S.newFile)}${button("collapse", "collapse-all", S.collapseAll)}${button("goto", "target", S.goToFile)}${button("more", "more", S.more, html`aria-haspopup="menu"`)}
    </div>
    <div class="ex-find" role="search" hidden>
      <input class="nc-input" type="search" placeholder="${S.find}" aria-label="${S.find}" autocomplete="off" spellcheck="false">
      <small role="status"></small>
      <button class="nc-chip" type="button" data-act="filter" aria-pressed="true" title="${S.filterHint}">${icon("check")}${S.filter}</button>
      ${button("closefind", "x", S.closeFind)}
    </div>`);
  host.append(root);
  const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const pick = $<HTMLButtonElement>(".ex-pick");
  const collapse = $<HTMLButtonElement>('[data-act="collapse"]');
  const goTo = $<HTMLButtonElement>('[data-act="goto"]');
  const bar = $(".ex-find");
  const input = $<HTMLInputElement>(".ex-find input");
  const status = $(".ex-find small");
  const chip = $<HTMLButtonElement>('[data-act="filter"]');

  let project: Project | undefined;
  let tree: Tree | undefined;
  let view: PaneView = { canGoToFile: false };
  let mounted = "";
  let unmount = () => {};
  let filter = true;
  /** No match was stepped to since the query changed: the first step goes to the first one. */
  let fresh = true;
  let panel: HTMLElement | undefined;

  // --- find -----------------------------------------------------------------------------------

  function drawStatus(): void {
    const found = tree?.find.get();
    const list = project && names.of(project.id).get();
    let text = "";
    if (input.value.trim() && list) {
      if (!list.at) text = list.error ?? S.loading;
      else if (found) text = found.total ? S.position(found.index + 1, found.total, filter && found.capped) : S.noMatch;
    }
    if (status.textContent !== text) status.textContent = text;
    status.title = filter && found?.capped ? S.cappedHint(MAX_FORCED_OPEN) : "";
  }

  function runFind(): void {
    void tree?.setFind(input.value, filter).then(drawStatus);
    drawStatus();
  }

  function step(delta: 1 | -1): void {
    if (!tree?.find.get()?.total) return;
    const by = fresh && delta > 0 ? 0 : delta;
    fresh = false;
    void tree.stepFind(by);
  }

  function hideFind(): void {
    bar.hidden = true;
    input.value = "";
    fresh = true;
    drawStatus();
  }

  function openFind(): void {
    if (!project) return;
    bar.hidden = false;
    input.focus();
    input.select();
    void names.ensure(project.id);
  }

  function closeFind(refocus = true): void {
    if (bar.hidden) return;
    hideFind();
    void tree?.setFind("", filter);
    if (refocus) tree?.focus();
  }

  input.addEventListener("input", () => {
    fresh = true;
    runFind();
  });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      closeFind();
    } else if (e.key === "ArrowDown" || (e.key === "Enter" && !e.shiftKey)) step(1);
    else if (e.key === "ArrowUp" || e.key === "Enter") step(-1);
    else return;
    e.preventDefault();
  });

  // --- header ---------------------------------------------------------------------------------

  const showsExcluded = (id: string): boolean => ui.state.get().showExcluded[id] ?? deps.setting<boolean | undefined>("explorer.showHidden") ?? false;

  function more(anchor: HTMLElement): void {
    const at = tree;
    const id = project?.id;
    if (!at || !id) return;
    const excluded = showsExcluded(id);
    const entries: MenuEntry[] = [];
    if (actions.search) entries.push({ label: S.search, icon: "search", run: () => actions.search!(id) });
    entries.push(
      { label: S.newFolder, icon: "folder-plus", run: () => void actions.files.create(at, id, "dir") },
      {
        label: S.refresh,
        icon: "refresh",
        run: () => {
          names.invalidate(id);
          void at.data.reloadAll();
          void at.data.git();
          if (!bar.hidden) void names.ensure(id);
        },
      },
      { label: excluded ? S.hideExcluded : S.showExcluded, icon: excluded ? "eye-off" : "eye", run: () => at.setShowExcluded(!excluded) },
    );
    if (view.openSecond) entries.push("sep", { label: S.secondTree, icon: "split-down", run: view.openSecond });
    if (view.close) entries.push("sep", { label: S.closeTree, icon: "x", run: view.close });
    const r = anchor.getBoundingClientRect();
    openMenu(doc, S.more, entries, r.left, r.bottom + 4);
  }

  root.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!el || !tree || !project || panel?.contains(el)) return;
    switch (el.dataset.act) {
      case "pick": return actions.openPicker(el, project);
      case "newfile": return void actions.files.create(tree, project.id, "file");
      case "collapse": return tree.collapseAll();
      case "goto": return actions.goToFile();
      case "more": return more(el);
      case "closefind": return closeFind();
      case "filter":
        filter = !filter;
        chip.setAttribute("aria-pressed", String(filter));
        return runFind();
    }
  });

  function drawHead(): void {
    if (!project) return;
    pick.title = project.path;
    pick.querySelector("span")!.textContent = project.name;
    const top = nodeId(project.id, "");
    const label = ui.state.get().expanded[project.id]?.some((id) => id !== top) ? S.collapseAll : S.expandAll;
    collapse.title = label;
    collapse.setAttribute("aria-label", label);
    goTo.disabled = !view.canGoToFile;
  }

  function cover(next?: HTMLElement): void {
    if (panel !== next) panel?.remove();
    panel = next;
    root.toggleAttribute("data-covered", !!next);
    if (!next) return;
    next.classList.add("ex-cover");
    root.append(next);
  }

  function mount(p: Project): void {
    const body = doc.createElement("div");
    root.append(body);
    const own = actions.files.mountTree(body, p.id, { find: openFind, findClosed: hideFind });
    tree = own;
    const stops = [actions.dnd.attach(body, p.id, own), own.find.subscribe(drawStatus), names.of(p.id).subscribe(drawStatus)];
    unmount = () => {
      for (const stop of stops) stop();
      own.destroy();
      body.remove();
      tree = undefined;
    };
  }

  return {
    get project() {
      return project;
    },
    get tree() {
      return tree;
    },
    show(next, nextView) {
      view = nextView;
      project = next;
      const key = next ? `${next.id}\n${next.path}` : "";
      if (key !== mounted) {
        mounted = key;
        cover();
        unmount();
        unmount = () => {};
        hideFind();
        if (next) mount(next);
      }
      drawHead();
    },
    openFind,
    closeFind,
    finding: () => !!input.value.trim(),
    cover,
    destroy() {
      unmount();
      root.remove();
    },
  };
}
