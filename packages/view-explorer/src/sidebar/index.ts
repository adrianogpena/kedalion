/** The Explorer sidebar (explorer.md L72-77, L142-158): projects, one or two trees, side, width and the collapsed state. */
import type { Project } from "@kedalion/contract/explorer";
import { emptyHtml } from "@kedalion/nocturne/empty-states.js";
import { html } from "@kedalion/nocturne/escaping.js";
import { effect } from "../../../ui/src/core/signal";
import type { FileActions } from "../actions/files";
import type { TreeDnd } from "../dnd/tree-dnd";
import { explorerSidebarStrings as S } from "@kedalion/strings";
import type { ExplorerState, FileRef } from "../types";
import { createFrame } from "./frame";
import { pickTree, secondTree, shownTrees, treesWithout } from "./model";
import { createPane, type TreePane } from "./pane";
import { openPicker } from "./picker";
import { addProjectByBrowsing, projectForm } from "./project-form";
import { splitBox } from "./split";
import "./sidebar.css";

const ERROR_KEY = "explorer.projects";
const TREE_MIN_PX = 120;

export interface SidebarOptions {
  files: Pick<FileActions, "mountTree" | "create">;
  dnd: Pick<TreeDnd, "attach">;
  /** Opens the search panel for a project; without it the header menu has no such item. */
  search?(project: string): void;
}

export interface Sidebar {
  /** The tree that had the focus last. */
  focused(): TreePane | undefined;
  /** `explorer.toggleSidebar`. */
  toggle(): void;
  /** `explorer.find`: the find bar of the focused tree. */
  openFind(): void;
  /** `explorer.collapseAll`. */
  collapseAll(): void;
  /** Selects an entry. `auto` (`explorer.autoReveal`) never changes the shown project, the find or the collapsed state. */
  reveal(ref: FileRef, opts?: { auto?: boolean; focus?: boolean; open?: boolean }): Promise<void>;
  /** Shows a panel in place of the focused tree; undefined removes it. */
  cover(panel?: HTMLElement): void;
  addProject(): Promise<void>;
  destroy(): void;
}

/** Puts the sidebar and `work` (the tabs) side by side into `host`, which needs a bounded height. */
export function mountSidebar(host: HTMLElement, work: HTMLElement, state: ExplorerState, opts: SidebarOptions): Sidebar {
  const { deps, ui, workspace } = state;
  const doc = host.ownerDocument;
  let dead = false;
  let started = false;
  /** False while a sidebar that starts collapsed was never opened: no tree is listed, and none measures its rows at zero height. */
  let seen = false;
  /** A removal is running: the trees stay as they are until it ends. */
  let removing = false;
  let active = 0;
  /** Removed here, while the list still has them. */
  const gone = new Set<string>();
  let ordering: Promise<void> = Promise.resolve();
  let closePicker = () => {};

  const listed = (): Project[] => state.projects.list.get().filter((p) => !gone.has(p.id));
  const shown = (): string[] => shownTrees(ui.state.get(), listed());

  const side = doc.createElement("aside");
  side.className = "ex-side";
  side.setAttribute("aria-label", S.files);
  const note = doc.createElement("div");
  note.className = "ex-side-note";
  note.innerHTML = String(html`<span class="nc-spin" aria-hidden="true"></span>${S.loading}`);
  const empty = doc.createElement("div");
  empty.innerHTML = String(emptyHtml({ icon: "folder", title: S.noProjects, text: S.noProjectsBody, action: { id: "add", label: S.addProject } }));
  empty.hidden = true;
  side.append(note, empty);

  const isRight = (): boolean => deps.setting<string | undefined>("explorer.sidebarSide") === "right";
  const frame = createFrame(host, side, work, (sizes) => ui.patch({ sizes }));
  frame.place(isRight());
  const trees = splitBox(side, {
    vertical: true,
    min: [TREE_MIN_PX, TREE_MIN_PX],
    defaults: [0.5, 0.5],
    label: S.resizeTrees,
    onSizes: (treeSizes) => ui.patch({ treeSizes }),
  });
  const panes = trees.panes.map((pane) =>
    createPane(pane, state, {
      files: opts.files,
      dnd: opts.dnd,
      search: opts.search,
      openPicker: showPicker,
      goToFile() {
        const route = workspace.activeRoute();
        if (route?.kind === "file") void reveal({ project: route.project, path: route.path }, { focus: true });
      },
    }),
  );
  trees.panes.forEach((pane, i) => {
    for (const type of ["focusin", "pointerdown"]) pane.addEventListener(type, () => (active = i));
  });

  const focused = (): TreePane | undefined => [panes[active], panes[0]].find((p) => p?.project);

  function draw(): void {
    if (dead) return;
    const s = ui.state.get();
    const hidden = !started || s.collapsed || workspace.maximized.get() !== undefined;
    frame.set(s.sizes, hidden);
    seen ||= !hidden;
    if (!seen || removing) return;
    const loaded = state.projects.loaded.get();
    const list = listed();
    const ids = loaded ? shownTrees(s, list) : [];
    note.hidden = loaded;
    empty.hidden = !loaded || ids.length > 0;
    trees.el.hidden = !ids.length;
    if (active >= ids.length) active = 0;
    trees.set(s.treeSizes, ids.length > 1 ? undefined : 0);
    const route = workspace.activeRoute();
    const canGoToFile = route?.kind === "file" && list.some((p) => p.id === route.project);
    const next = secondTree(ids, list);
    panes.forEach((pane, i) =>
      pane.show(list.find((p) => p.id === ids[i]), {
        canGoToFile,
        openSecond: next ? () => ui.patch({ trees: [...ids, next] }) : undefined,
        close: ids.length > 1 ? () => ui.patch({ trees: ids.filter((_, at) => at !== i) }) : undefined,
      }),
    );
  }

  // --- projects -------------------------------------------------------------------------------

  const report = (error: unknown) => deps.notify.errorBar(ERROR_KEY, error instanceof Error ? error.message : String(error));

  function showPicker(anchor: HTMLElement, project: Project): void {
    const slot = Math.max(0, panes.findIndex((p) => p.project?.id === project.id));
    closePicker();
    closePicker = openPicker(anchor, listed(), project, {
      pick: (id) => ui.patch({ trees: pickTree(shown(), slot, id) }),
      add: () => void addProject(slot),
      edit: (p) => void editProject(p),
      remove: (p) => void removeProject(p).catch(report),
      order,
    });
  }

  /** The topic `projects` can arrive after the reply: an unknown id would show another project meanwhile. */
  function whenListed(id: string, then: () => void): void {
    if (state.projects.get(id)) return then();
    const off = state.projects.list.subscribe((list) => {
      if (!list.some((p) => p.id === id)) return;
      off();
      waits.delete(off);
      if (!dead) then();
    });
    waits.add(off);
  }
  const waits = new Set<() => void>();

  async function addProject(slot = active): Promise<void> {
    let project: Project | undefined;
    try {
      project = await addProjectByBrowsing(deps.ask, state.projects);
    } catch (e) {
      deps.notify.errorBar(ERROR_KEY, e instanceof Error ? e.message : String(e));
      return;
    }
    if (!project || dead) return;
    deps.notify.errorBar(ERROR_KEY, undefined);
    whenListed(project.id, () => ui.patch({ trees: pickTree(shown(), slot, project.id), collapsed: false }));
    deps.notify.notice(S.added(project.name));
  }

  async function editProject(project: Project): Promise<void> {
    const saved = await projectForm(doc, deps.ask, state.projects, project);
    if (saved && saved.path !== project.path) state.names.invalidate(project.id);
  }

  async function removeProject(project: Project): Promise<void> {
    const answer = await deps.ask.confirm({ title: S.removeTitle(project.name), message: S.removeBody, ok: S.removeOk, danger: true });
    if (!answer.ok || dead) return;
    const before = shown();
    const after = treesWithout(before, listed(), project.id);
    let removed = false;
    removing = true;
    try {
      removed = await state.removeProject(project.id);
    } finally {
      removing = false;
      if (removed) gone.add(project.id);
      ui.patch({ trees: removed ? after : before });
      draw();
    }
    if (removed) deps.notify.notice(S.removed(project.name));
  }

  /** One at a time, so the last order sent is the one that stays. */
  function order(ids: string[]): void {
    ordering = ordering.then(async () => {
      try {
        await deps.call("projects.order", { ids });
        deps.notify.errorBar(ERROR_KEY, undefined);
      } catch (error) {
        report(error);
      }
    });
  }

  // --- view commands --------------------------------------------------------------------------

  const uncollapse = () => {
    if (ui.state.get().collapsed) ui.patch({ collapsed: false });
  };

  async function reveal(ref: FileRef, { auto = false, focus = false, open = false } = {}): Promise<void> {
    await starting;
    if (dead || !listed().some((p) => p.id === ref.project)) return;
    const paneOf = () => panes.find((p) => p.project?.id === ref.project);
    if (!auto) {
      uncollapse();
      if (!paneOf()) ui.patch({ trees: pickTree(shown(), active, ref.project) });
    }
    const pane = paneOf();
    if (!pane || (auto && pane.finding())) return;
    // The filter can hide the entry.
    pane.closeFind(false);
    await pane.tree?.reveal(ref.path, { focus, open });
  }

  empty.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("button")) void addProject(0);
  });

  const starting = ui.load().then(() => {
    started = true;
    draw();
  });
  const offs = [
    ui.state.subscribe(draw),
    state.projects.list.subscribe(draw),
    state.projects.loaded.subscribe(draw),
    workspace.layout.subscribe(draw),
    workspace.maximized.subscribe(draw),
    effect(() => {
      const right = isRight();
      // Outside the effect: what `place` reads must not run it again.
      queueMicrotask(() => {
        if (!dead) frame.place(right);
      });
    }),
  ];
  draw();

  return {
    focused,
    toggle: () => ui.patch({ collapsed: !ui.state.get().collapsed }),
    openFind() {
      uncollapse();
      focused()?.openFind();
    },
    collapseAll: () => focused()?.tree?.collapseAll(),
    reveal,
    cover(panel) {
      if (panel) uncollapse();
      const at = focused();
      for (const pane of panes) pane.cover(panel && pane === at ? panel : undefined);
    },
    addProject: () => addProject(),
    destroy() {
      dead = true;
      closePicker();
      for (const off of [...offs, ...waits]) off();
      for (const pane of panes) pane.destroy();
      frame.destroy();
    },
  };
}
