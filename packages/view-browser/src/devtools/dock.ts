import { devtoolsTabs } from "@kedalion/nocturne/devtools-panel.js";
import { initDock } from "@kedalion/nocturne/dock-panel.js";
import { signal, type Signal } from "../../../ui/src/core/signal";
import "../css/devtools-dock.css";
import type { BrowserCtx } from "../ctx";
import { browserDockStrings as S } from "@kedalion/strings";
import { createLogBook } from "./logs";
import { mountConsole } from "./panes/console";
import { mountCookies } from "./panes/cookies";
import { mountDevice } from "./panes/device";
import { mountFrontend } from "./panes/frontend";
import { mountNetwork } from "./panes/network";
import { mountRules } from "./panes/rules";
import { mountStorage } from "./panes/storage";
import type { DevtoolsCtx, DevtoolsState, DockHandle, DockSide, MountPane, PaneId } from "./types";
import { loadDevtoolsState, saveDevtoolsState } from "./ui-state";

const ORDER: readonly PaneId[] = ["elements", "sources", "console", "network", "cookies", "storage", "rules", "device"];
const FRONTEND: readonly PaneId[] = ["elements", "sources"];

const PANES: Record<PaneId, MountPane> = {
  elements: (el, dt, visible) => mountFrontend(el, dt, visible, "elements"),
  sources: (el, dt, visible) => mountFrontend(el, dt, visible, "sources"),
  console: (el, dt, visible) => mountConsole(el, dt, visible),
  network: (el, dt, visible) => mountNetwork(el, dt, visible),
  cookies: (el, dt, visible) => mountCookies(el, dt, visible),
  storage: (el, dt, visible) => mountStorage(el, dt, visible),
  rules: (el, dt, visible) => mountRules(el, dt, visible),
  device: (el, dt, visible) => mountDevice(el, dt, visible),
};

export interface DockDeps {
  /** Replaces panes, for tests. */
  panes?: Partial<Record<PaneId, MountPane>>;
}

const icon = (name: string) => `<svg class="nc-icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const tool = (attrs: string, label: string, name: string) =>
  `<button class="nc-btn" data-variant="quiet" data-icon data-size="sm" type="button" ${attrs} aria-label="${label}" title="${label}">${icon(name)}</button>`;

const tabHtml = (id: PaneId) => `<button type="button" role="tab" id="br-dt-tab-${id}" aria-controls="br-dt-panel-${id}" aria-selected="false" data-item>${S[id]}</button>`;

const panelHtml = (id: PaneId) => `<div class="nc-devtools-panel" role="tabpanel" id="br-dt-panel-${id}" aria-labelledby="br-dt-tab-${id}" hidden></div>`;

const DOCK_HTML =
  `<div class="nc-dock-work"></div>` +
  `<section class="nc-dock" aria-label="${S.dock}" hidden>` +
  `<div class="nc-dock-grip" role="separator" tabindex="0" aria-label="${S.resize}"></div>` +
  `<header class="nc-dock-bar"><div class="nc-devtools-tabs" role="tablist" aria-label="${S.tabs}">${ORDER.map(tabHtml).join("")}</div>` +
  `<div class="nc-dock-tools">` +
  tool(`data-side="right" aria-pressed="false"`, S.dockRight, "panel-right") +
  tool(`data-side="bottom" aria-pressed="false"`, S.dockBottom, "panel-bottom") +
  tool("data-dock-close", S.close, "x") +
  `</div></header>` +
  `<div class="nc-dock-body nc-cq"><div class="nc-devtools">${ORDER.map(panelHtml).join("")}</div></div>` +
  `</section>`;

/** Fills `host` (`.br-content`) with the work area and the dock. Spec: browser.md L316-319. Mock: browser-devtools.js L20-60. */
export function mountDock(host: HTMLElement, ctx: BrowserCtx, deps: DockDeps = {}): DockHandle {
  const { store } = ctx;
  const panes: Record<PaneId, MountPane> = { ...PANES, ...deps.panes };
  const root = document.createElement("div");
  root.className = "nc-dock-host br-dt-dock";
  root.dataset.dock = "right";
  root.innerHTML = DOCK_HTML;
  host.append(root);

  const work = root.querySelector<HTMLElement>(".nc-dock-work")!;
  const dock = root.querySelector<HTMLElement>(".nc-dock")!;
  const tabBar = dock.querySelector<HTMLElement>(".nc-devtools-tabs")!;
  const body = dock.querySelector<HTMLElement>(".nc-dock-body > .nc-devtools")!;
  const tabEls = new Map(ORDER.map((id) => [id, dock.querySelector<HTMLElement>(`#br-dt-tab-${id}`)!]));
  const panelEls = new Map(ORDER.map((id) => [id, dock.querySelector<HTMLElement>(`#br-dt-panel-${id}`)!]));

  const logs = createLogBook(ctx);
  const open = signal(false);
  const frontend = signal(false);
  const mounted = new Map<PaneId, { visible: Signal<boolean>; dispose: () => void }>();

  let state: DevtoolsState = { open: false, side: "right", width: 480, height: 320, tab: "elements" };
  // What the user did before the stored state arrived; it wins over the stored one.
  const early: Partial<DevtoolsState> = {};
  let loaded = false;
  let disposed = false;
  let applying = false;
  let opener: HTMLElement | undefined;
  let layout: { open(on: boolean): void; destroy(): void } | undefined;

  const change = (patch: Partial<DevtoolsState>): void => {
    Object.assign(state, patch);
    if (loaded) saveDevtoolsState(state);
    else Object.assign(early, patch);
  };

  const showError = (id: PaneId, e: unknown): void => {
    const box = document.createElement("div");
    box.className = "nc-devtools-msg";
    box.dataset.tone = "warn";
    box.textContent = e instanceof Error && e.message ? `${S.paneFailed} ${e.message}` : S.paneFailed;
    panelEls.get(id)!.replaceChildren(box);
  };

  const guard = (id: PaneId, run: () => void): void => {
    try {
      run();
    } catch (e) {
      showError(id, e);
    }
  };

  const unmount = (id: PaneId): void => {
    const pane = mounted.get(id);
    if (!pane) return;
    mounted.delete(id);
    guard(id, pane.dispose);
    panelEls.get(id)!.replaceChildren();
  };

  const mount = (id: PaneId): void => {
    if (mounted.has(id)) return;
    const pane = { visible: signal(false), dispose: () => {} };
    mounted.set(id, pane);
    guard(id, () => {
      pane.dispose = panes[id](panelEls.get(id)!, dt, pane.visible);
    });
  };

  const current = (): PaneId => (!frontend.get() && FRONTEND.includes(state.tab) ? "console" : state.tab);

  const count = (): void => tabs.setCount("br-dt-tab-console", open.get() ? logs.errorCount.get() : 0);

  const apply = (): void => {
    if (!loaded || disposed) return;
    const isOpen = state.open && store.activeId.get() !== undefined;
    const shown = current();
    applying = true;
    tabs.select(tabEls.get(shown)!);
    applying = false;
    if (isOpen !== open.get()) {
      logs.setActive(isOpen);
      layout!.open(isOpen);
      open.set(isOpen);
    }
    if (isOpen) mount(shown);
    for (const [id, pane] of mounted) guard(id, () => pane.visible.set(isOpen && id === shown));
    count();
  };

  const focusInDock = (): boolean => dock.contains(document.activeElement);

  const setOpen = (on: boolean): void => {
    if (on && !focusInDock()) opener = (document.activeElement as HTMLElement | null) ?? undefined;
    const restore = !on && (focusInDock() || document.activeElement === document.body);
    change({ open: on });
    apply();
    if (restore && opener?.isConnected) opener.focus();
  };

  const dt: DevtoolsCtx = {
    browser: ctx,
    logs,
    frontend,
    show(pane) {
      change({ tab: pane });
      setOpen(true);
    },
  };

  const tabs = devtoolsTabs(dock, {
    onSelect(tabId: string) {
      if (applying) return;
      const pane = ORDER.find((id) => tabEls.get(id)!.id === tabId);
      if (!pane) return;
      change({ tab: pane });
      apply();
    },
  });

  const syncFrontend = (): void => {
    const on = frontend.get();
    if (on === (tabEls.get("elements")!.parentElement !== null)) return;
    if (on) {
      tabBar.prepend(...FRONTEND.map((id) => tabEls.get(id)!));
      body.prepend(...FRONTEND.map((id) => panelEls.get(id)!));
      return;
    }
    for (const id of FRONTEND) {
      // A detached iframe loses its page and its ticket is spent, so the pane goes with it.
      unmount(id);
      tabEls.get(id)!.remove();
      panelEls.get(id)!.remove();
    }
  };

  const onStatus = (): void => {
    frontend.set(store.status.get()?.capabilities?.devtoolsFrontend === true);
    syncFrontend();
    apply();
  };

  root.addEventListener("dock-close", () => setOpen(false));
  dock.addEventListener("focusin", (e) => {
    const from = e.relatedTarget as HTMLElement | null;
    if (from && !dock.contains(from)) opener = from;
  });

  const offs = [store.status.subscribe(onStatus), store.activeId.subscribe(apply), logs.errorCount.subscribe(count)];
  onStatus();

  void loadDevtoolsState().then((stored) => {
    if (disposed) return;
    state = { ...stored, ...early };
    loaded = true;
    if (Object.keys(early).length) saveDevtoolsState(state);
    layout = initDock(root, {
      min: { right: 280, bottom: 120 },
      max: 900,
      state: { side: state.side, size: { right: state.width, bottom: state.height } },
      onChange(next: { side: DockSide; size: { right: number; bottom: number } }) {
        change({ side: next.side, width: next.size.right, height: next.size.bottom });
      },
    });
    apply();
  });

  return {
    work,
    open,
    toggle() {
      if (disposed || store.activeId.get() === undefined) return;
      setOpen(!state.open);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const off of offs) off();
      for (const id of [...mounted.keys()]) unmount(id);
      logs.dispose();
      tabs.destroy();
      layout?.destroy();
      root.remove();
    },
  };
}
