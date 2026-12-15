/** The panes of the Explorer (explorer.md L165-180): the split layout and the tab strips, drawn from the workspace store. */
import { tabDrag } from "@kedalion/nocturne/tab-strip.js";
import { effect } from "../../../ui/src/core/signal";
import type { FileActions } from "../actions/files";
import type { MenuEntry } from "../actions/menu";
import { openMenu } from "../actions/menu-view";
import type { GitTone } from "../model/git-marks";
import {
  activate,
  activeTab,
  addTab,
  cycleTab,
  findTab,
  focusedPane,
  layoutTree,
  moveTab,
  newTab,
  nudgeSplit,
  type PaneDirection,
  paneInDirection,
  pinTab,
  resizeSplit,
  selectIndex,
  splitPane,
} from "../model/layout";
import { explorerPanesStrings as S } from "@kedalion/strings";
import type { ExplorerState, FileRef, Layout, Pane, Route, Tab } from "../types";
import { createPaneFrame, moveInto } from "./frame";
import { tabMenu } from "./menu";
import { createPaneView, type PaneView } from "./pane";
import { tabLabels } from "./titles";
import "./panes.css";

/** The content of one tab. It is kept while the tab is open, hidden when another one is selected. */
export interface TabView {
  /** On screen or not, also when another pane is maximized; first called right after the view was made. */
  shown?(visible: boolean): void;
  focus?(): void;
  /** The items of the "Tab actions" button. */
  menu?(): MenuEntry[];
  /**
   * The tab has a new route (navigated, renamed, saved elsewhere). True: the view took it, and opened the
   * tab's buffer again if the file is another one. Else the view is destroyed and made again.
   */
  update?(tab: Tab<Route>): boolean;
  destroy(): void;
}

/** What a pane shows between the strip and the content, e.g. the path bar. */
export interface PaneHeader {
  show(tab: Tab<Route>): void;
  destroy(): void;
}

export interface PanesOptions {
  /** Fills `host`, which is in the document; opens the tab's buffer before it returns. */
  content(tab: Tab<Route>, host: HTMLElement): TabView;
  header?(host: HTMLElement): PaneHeader;
  files: Pick<FileActions, "copyPath" | "openInBrowser">;
  reveal(ref: FileRef): void;
  /** The Git colour of a file's name; may read signals. Not asked while `explorer.gitDecorations` is off. */
  gitTone?(ref: FileRef): GitTone | undefined;
}

export interface Panes {
  /** The content of the active tab. */
  active(): TabView | undefined;
  /** Puts the keyboard into the active tab. */
  focus(): void;
  newTab(): void;
  close(): void;
  cycle(step: 1 | -1): void;
  /** 0-based; past the end is the last tab. */
  select(index: number): void;
  split(side: "right" | "down"): void;
  maximize(): void;
  focusPane(dir: PaneDirection): void;
  resize(dir: PaneDirection): void;
  destroy(): void;
}

interface Mounted {
  host: HTMLElement;
  view: TabView;
  route: Route;
  visible?: boolean;
}
interface PaneParts {
  view: PaneView;
  header?: PaneHeader;
  /** What the header shows. */
  headed?: { id: string; route: Route };
}

const tabsOf = (l: Layout<Route>): Tab<Route>[] => l.panes.flatMap((p) => p.tabs);

/** Fills `host`, which needs a bounded height. */
export function mountPanes(host: HTMLElement, state: ExplorerState, opts: PanesOptions): Panes {
  const { workspace, buffers, deps } = state;
  const doc = host.ownerDocument;
  const root = doc.createElement("div");
  root.className = "ex-work";
  host.append(root);

  const panes = new Map<string, PaneParts>();
  const views = new Map<string, Mounted>();
  let lastActive: string | undefined;
  let drawing = false;
  let again = false;
  /** The user is moving the focus: it must not be moved for them. */
  let entering = false;
  let closeMenu = () => {};

  const frame = createPaneFrame(
    root,
    (id) => panes.get(id)!.view.el,
    (path, sizes) => workspace.update((l) => resizeSplit(l, path, sizes)),
  );
  const drag = tabDrag([], {
    onDrop({ id, to, index }: { id: string; to: HTMLElement; index: number }) {
      const target = [...panes].find(([, p]) => p.view.list === to)?.[0];
      if (target) workspace.update((l) => moveTab(l, id, target, index));
    },
  }) as { refresh(lists: HTMLElement[]): void; destroy(): void };

  const activeId = () => activeTab(workspace.layout.get()).id;
  const activeView = () => views.get(activeId())?.view;
  const listed = (project: string) => state.projects.list.get().some((p) => p.id === project);

  // --- commands -------------------------------------------------------------------------------

  const create = (pane?: string) => workspace.update((l) => addTab(l, newTab<Route>({ kind: "untitled", lang: "text" }), pane));
  const split = (tabId: string, side: "right" | "down") => workspace.update((l) => splitPane(l, tabId, side));
  const pin = (tabId: string) => workspace.update((l) => pinTab(l, tabId));
  const maximize = () => workspace.maximized.set(workspace.maximized.get() === undefined ? focusedPane(workspace.layout.get()).id : undefined);

  function showMenu(label: string, entries: MenuEntry[], x: number, y: number): void {
    closeMenu();
    if (entries.length) closeMenu = openMenu(doc, label, entries, x, y);
  }

  const showTabMenu = (tabId: string, x: number, y: number) =>
    showMenu(
      S.menu,
      tabMenu(workspace.layout.get(), tabId, listed, {
        close: (id, mode) => void workspace.close(id, mode),
        pin,
        split,
        move: (id, pane, index) => workspace.update((l) => moveTab(l, id, pane, index)),
        reveal: opts.reveal,
        openInBrowser: (ref) => void opts.files.openInBrowser(ref),
        copyPath: (ref, full) => void opts.files.copyPath(ref, full),
      }),
      x,
      y,
    );

  function enter(id: string): void {
    const l = workspace.layout.get();
    const pane = l.panes.find((p) => p.id === id);
    if (drawing || !pane || l.focused === id) return;
    entering = true;
    try {
      workspace.update((now) => activate(now, id, pane.active));
    } finally {
      entering = false;
    }
  }

  // --- drawing --------------------------------------------------------------------------------

  function createPane(id: string): PaneParts {
    const paneOf = () => workspace.layout.get().panes.find((p) => p.id === id);
    const view = createPaneView(doc, id, {
      entered: () => enter(id),
      select: (tabId) => workspace.update((l) => activate(l, id, tabId)),
      clicked: () => activeView()?.focus?.(),
      close: (tabId) => void workspace.close(tabId),
      pin,
      menu: showTabMenu,
      create: () => create(id),
      split: () => {
        const pane = paneOf();
        if (pane) split(pane.active, "right");
      },
      maximize,
      more: (x, y) => showMenu(S.more, views.get(paneOf()?.active ?? "")?.view.menu?.() ?? [], x, y),
    });
    return { view, header: opts.header?.(view.header) };
  }

  function unmount(tabId: string, mounted: Mounted): void {
    views.delete(tabId);
    mounted.view.destroy();
    mounted.host.remove();
  }

  /** The views that are gone or cannot follow their tab's new route. */
  function dropViews(l: Layout<Route>): void {
    for (const [id, mounted] of [...views]) {
      const tab = findTab(l, id);
      if (tab?.route === mounted.route) continue;
      if (tab && mounted.view.update?.(tab)) mounted.route = tab.route;
      else unmount(id, mounted);
    }
  }

  function drawBody(pane: Pane<Route>, body: HTMLElement, visible: boolean): void {
    for (const tab of pane.tabs) {
      const on = tab.id === pane.active;
      let mounted = views.get(tab.id);
      if (!mounted && !on) continue;
      if (mounted) moveInto(body, mounted.host);
      else {
        const viewHost = doc.createElement("div");
        viewHost.className = "ex-view";
        body.append(viewHost);
        mounted = { host: viewHost, view: opts.content(tab, viewHost), route: tab.route };
        views.set(tab.id, mounted);
      }
      mounted.host.hidden = !on;
      if (mounted.visible !== (on && visible)) {
        mounted.visible = on && visible;
        mounted.view.shown?.(mounted.visible);
      }
    }
  }

  function drawStrips(): void {
    const l = workspace.layout.get();
    const names = new Map(state.projects.list.get().map((p) => [p.id, p.name]));
    const labels = tabLabels(tabsOf(l), (id) => names.get(id) ?? "");
    const toned = deps.setting<boolean | undefined>("explorer.gitDecorations") !== false;
    const toneOf = (id: string) => {
      const route = findTab(l, id)?.route;
      return toned && route?.kind === "file" ? opts.gitTone?.({ project: route.project, path: route.path }) : undefined;
    };
    for (const pane of l.panes) panes.get(pane.id)?.view.drawStrip(pane, labels, toneOf);
  }

  function drawPanes(): void {
    const l = workspace.layout.get();
    const max = workspace.maximized.get();
    const gone = [...panes.keys()].filter((id) => !l.panes.some((p) => p.id === id));
    const added = l.panes.filter((p) => !panes.has(p.id));
    dropViews(l);
    for (const pane of added) panes.set(pane.id, createPane(pane.id));
    const removeOld = frame.draw(layoutTree(l), max);
    for (const pane of l.panes) {
      const parts = panes.get(pane.id)!;
      const { view, header } = parts;
      drawBody(pane, view.body, max === undefined || max === pane.id);
      const tab = pane.tabs.find((t) => t.id === pane.active)!;
      if (header && (parts.headed?.id !== tab.id || parts.headed.route !== tab.route)) header.show(tab);
      parts.headed = { id: tab.id, route: tab.route };
      view.setState({ focused: pane.id === l.focused, maximized: max === pane.id, hasMenu: !!views.get(pane.active)?.view.menu });
    }
    for (const id of gone) {
      panes.get(id)!.header?.destroy();
      panes.delete(id);
    }
    removeOld();
    if (gone.length || added.length) drag.refresh([...panes.values()].map((p) => p.view.list));
    drawStrips();
  }

  /** The keyboard goes on in the active tab when the element that had it was hidden or removed. */
  function keepFocus(had: Element, changed: boolean): void {
    if (had.getAttribute("role") === "tab") panes.get(workspace.layout.get().focused)?.view.focusTab();
    else if (changed || !root.contains(doc.activeElement)) activeView()?.focus?.();
  }

  function draw(): void {
    // A view that changes the layout while it is made.
    if (drawing) return void (again = true);
    const had = root.contains(doc.activeElement) ? doc.activeElement : null;
    const before = lastActive;
    drawing = true;
    try {
      do {
        again = false;
        drawPanes();
      } while (again);
      lastActive = activeId();
      if (had && !entering) keepFocus(had, before !== lastActive);
    } finally {
      drawing = false;
    }
    if (before !== undefined && before !== lastActive) buffers.blurred(before);
  }

  draw();
  const offs = [workspace.layout.subscribe(draw), workspace.maximized.subscribe(draw), effect(drawStrips)];

  return {
    active: activeView,
    focus: () => activeView()?.focus?.(),
    newTab: () => create(),
    close: () => void workspace.close(activeId()),
    cycle: (step) => workspace.update((l) => cycleTab(l, step)),
    select: (index) => workspace.update((l) => selectIndex(l, index)),
    split: (side) => split(activeId(), side),
    maximize,
    focusPane(dir) {
      const l = workspace.layout.get();
      const pane = l.panes.find((p) => p.id === paneInDirection(l, dir));
      if (pane) workspace.update((now) => activate(now, pane.id, pane.active));
    },
    resize: (dir) => workspace.update((l) => nudgeSplit(l, dir)),
    destroy() {
      for (const off of offs) off();
      closeMenu();
      drag.destroy();
      for (const [id, mounted] of [...views]) unmount(id, mounted);
      for (const { header } of panes.values()) header?.destroy();
      panes.clear();
      root.remove();
    },
  };
}
