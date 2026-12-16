/**
 * One Explorer per page: the state, the sidebar, the panes and what joins them. It is made on the first
 * visit and kept when the view goes off screen (drafts, undo history and editors stay); `attach` and
 * `detach` follow the shell, and the commands exist only in between.
 */
import { saveSetting, setting } from "../../../ui/src/core/config";
import { route } from "../../../ui/src/core/router";
import { effect } from "../../../ui/src/core/signal";
import { onTopic } from "../../../ui/src/core/socket";
import { ask, notify } from "../../../ui/src/core/services";
import { createFileActions } from "../actions/files";
import { call, stream } from "../api";
import { createCurlFeature, type CurlFeatureOptions } from "../curl/feature";
import { createTreeDnd } from "../dnd/tree-dnd";
import { richEditor } from "../markdown/rich/editor";
import { createPathBar, createRecent } from "../nav";
import { mountPanes } from "../panes";
import { createQuickOpen, createSearchPanel, type SearchPanel } from "../search";
import { mountSidebar, type Sidebar } from "../sidebar";
import { createSqlFeature, type SqlFeatureOptions } from "../sql/feature";
import { createXmlQueryFeature } from "../sql/xml";
import { createExplorerState } from "../state/persist";
import { watchTerminals } from "../terminal/watch";
import { type UiStateIo, uiStateIo } from "../state/ui";
import { explorerHostStrings as S } from "@kedalion/strings";
import type { ExplorerState, FileRef, StateDeps } from "../types";
import { untitledAsk } from "../untitled";
import type { Tree } from "../tree/view";
import { type CommandTarget, registerExplorerCommands } from "./commands";
import { openCompare } from "./compare";
import { builtInKinds } from "./content";
import { openInbound, parseInbound } from "./inbound";
import { currentRichEditor, mountKind, registerRichEditor, registerTextFeature, type TabServices } from "./kinds";
import { autoReveal, createTabMarks, syntaxTheme } from "./reactions";
import "./host.css";

export interface ExplorerHostOptions {
  /** Tests pass fakes. */
  deps?: StateDeps;
  io?: UiStateIo;
  sql?: SqlFeatureOptions;
  curl?: CurlFeatureOptions;
  /** Brings the Browser view forward after "Open in Kedalion browser". */
  showBrowser?(): void;
}

export interface ExplorerHost {
  state: ExplorerState;
  /** The state is restored and the view is built. */
  ready: Promise<void>;
  attach(parent: HTMLElement): void;
  detach(): void;
  destroy(): void;
}

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Stores one setting by its dotted key: the group, then the flat key. */
function setSetting(key: string, value: unknown): void {
  const dot = key.indexOf(".");
  saveSetting({ [key.slice(0, dot)]: { [key.slice(dot + 1)]: value } }).catch((error: unknown) =>
    notify.errorBar("explorer", error instanceof Error ? error.message : String(error)),
  );
}

/** Drops the inbound params from the address without a history entry, so a remount does not open them again. */
function clearParams(): void {
  const popped = /^#\/popout\//.test(globalThis.location?.hash ?? "");
  globalThis.history?.replaceState(globalThis.history.state, "", `#${popped ? "/popout" : ""}/explorer`);
  route.set({ view: "explorer", params: new URLSearchParams() });
}

export function createExplorer(doc: Document, options: ExplorerHostOptions = {}): ExplorerHost {
  let sidebar: Sidebar | undefined;
  const base: StateDeps = options.deps ?? { call, stream, onTopic, setting, ask, notify, now: Date.now };
  const deps: StateDeps = {
    ...base,
    // The first save of an untitled tab starts in the focused tree's project.
    ask: untitledAsk(base.ask, () => sidebar?.focused()?.project?.path),
  };
  const state = createExplorerState(deps, options.io ?? uiStateIo());
  const win = doc.defaultView!;

  const el = doc.createElement("div");
  el.className = "ex-root";
  el.innerHTML = `<header class="nc-top"><div class="nc-top-end"></div></header><div class="ex-host"><p class="ex-center"></p></div>`;
  const body = el.querySelector<HTMLElement>(".ex-host")!;
  body.firstElementChild!.textContent = S.loading;

  // --- what the trees know ----------------------------------------------------------------------

  const trees = new Set<{ project: string; tree: Tree }>();

  /** At or below a link out of the project, as far as a tree has listed the folders. */
  function isExternal(ref: FileRef): boolean {
    for (const { project, tree } of trees) {
      if (project !== ref.project) continue;
      for (let at = ref.path; at; at = parentOf(at)) {
        const name = at.slice(at.lastIndexOf("/") + 1);
        const entry = tree.data.folders.get(parentOf(at))?.find((e) => e.name === name);
        if (entry?.external || entry?.outside || entry?.readOnly) return true;
      }
    }
    return false;
  }

  // --- the parts --------------------------------------------------------------------------------

  const offs: Array<() => void> = [];
  let target: CommandTarget | undefined;
  let closeQuickOpen = () => {};
  let dead = false;

  function build(): void {
    body.replaceChildren();
    // Before the panes: a tab reads the features when it is mounted.
    const sql = createSqlFeature(state, options.sql);
    offs.push(registerTextFeature(sql), registerTextFeature(createXmlQueryFeature(state, sql)), registerTextFeature(createCurlFeature(state, options.curl)));
    if (!currentRichEditor()) offs.push(registerRichEditor(richEditor));
    const work = doc.createElement("div");
    work.className = "ex-main";

    const actions = createFileActions(state, { showBrowser: options.showBrowser });
    const files: typeof actions = {
      ...actions,
      mountTree(host, project, hooks) {
        const tree = actions.mountTree(host, project, hooks);
        const entry = { project, tree };
        trees.add(entry);
        const destroy = tree.destroy.bind(tree);
        tree.destroy = () => {
          trees.delete(entry);
          destroy();
        };
        return tree;
      },
    };
    let search: SearchPanel | undefined;
    const side = (sidebar = mountSidebar(body, work, state, {
      files,
      dnd: createTreeDnd(state, files),
      search: (project) => search?.open(project),
    }));
    const searchPanel = (search = createSearchPanel(state, { sidebar: side }));
    const recent = createRecent(state.workspace);
    const quickOpen = createQuickOpen(state, { recent });
    closeQuickOpen = () => quickOpen.close();
    const marks = createTabMarks(state);
    const showInTree = (ref: FileRef) => void side.reveal(ref, { focus: true });

    let closeCompare = () => {};
    const services: TabServices = {
      setSetting,
      isExternal,
      compare(ref, draft) {
        closeCompare();
        closeCompare = openCompare(doc, deps, ref, draft);
      },
      showInTree,
      addProject: () => void side.addProject(),
    };
    const kinds = builtInKinds(services, recent);
    const panes = mountPanes(work, state, {
      content: (tab, host) => mountKind({ state, tab, host }, kinds),
      header: createPathBar(state, { reveal: showInTree }),
      files,
      reveal: showInTree,
      gitTone: marks.tone,
    });

    offs.push(
      watchTerminals(state),
      syntaxTheme(state, doc.documentElement),
      autoReveal(state, (ref) => void side.reveal(ref, { auto: true })),
      () => {
        closeCompare();
        quickOpen.destroy();
        searchPanel.close();
        panes.destroy();
        side.destroy();
        actions.dispose();
        recent.dispose();
        marks.destroy();
      },
    );
    target = {
      state,
      panes,
      sidebar: side,
      root: el,
      search: (project) => searchPanel.open(project),
      quickOpen: () => quickOpen.open(),
      isExternal,
      setSetting,
    };
  }

  const ready = state.ready.then(() => {
    if (!dead) build();
  });

  // --- page events ------------------------------------------------------------------------------

  // Editors keep their keys to themselves; what CodeMirror does not handle reaches the commands.
  el.addEventListener("focusin", (e) => (e.target as Element).closest?.(".cm-editor")?.setAttribute("data-keys-allow", "*"));
  const blurred = () => state.buffers.blurred();
  win.addEventListener("blur", blurred);

  let detachers: Array<() => void> = [];

  /** `blur` runs auto-save `onFocusChange`. Not on destroy: a pop-out already has the drafts. */
  function detach(blur = true): void {
    if (!el.isConnected && !detachers.length) return;
    for (const off of detachers) off();
    detachers = [];
    closeQuickOpen();
    if (blur) blurred();
    el.remove();
  }

  function takeInbound(): void {
    const at = route.get();
    if (at.view !== "explorer") return;
    const inbound = parseInbound(at.params);
    if (!inbound) return;
    clearParams();
    void ready.then(() => {
      const side = sidebar;
      if (side && !dead) return openInbound(state, inbound, (ref, opts) => side.reveal(ref, opts));
    });
  }

  return {
    state,
    ready,
    attach(parent) {
      detach();
      parent.append(el);
      detachers = [registerExplorerCommands(() => target), effect(() => {
        route.get();
        // Outside the effect: taking the params sets the route.
        queueMicrotask(takeInbound);
      })];
    },
    detach: () => detach(),
    destroy() {
      if (dead) return;
      detach(false);
      dead = true;
      target = undefined;
      win.removeEventListener("blur", blurred);
      for (const off of offs) off();
      state.dispose();
    },
  };
}
