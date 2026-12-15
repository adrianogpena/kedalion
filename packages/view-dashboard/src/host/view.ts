import { go } from "../../../ui/src/core/router";
import { ask, notify } from "../../../ui/src/core/services";
import { el, icon, iconButton } from "../../../ui/src/overlays/dom";
import { api } from "../api";
import { modal } from "../dialogs/modal";
import { mountConnections } from "../settings/connections";
import { dashboardHostStrings as S } from "@kedalion/strings";
import { kindTitle } from "../kinds";
import type { LayoutState, Preset } from "@kedalion/contract/dashboard";
import type { DialogsApi, LayoutItem, PanelKind, SideHost } from "../types";
import { COLS, MAX_ITEMS, MAX_LAYOUTS, MAX_PRESETS, nextLayoutId, place, type Box } from "./grid";
import { openMenu, openMenuAt, closeMenu, type MenuEntry } from "./menu";
import {
  activeLayout,
  addItem,
  addLayout,
  blockedOn,
  changeBox,
  deleteLayout,
  duplicateLayout,
  emptyState,
  findItem,
  mergeConfig,
  moveToLayout,
  newModel,
  removeItem,
  renameLayout,
  replaceConfig,
  setCollapsed,
  setIcon,
  setTitle,
  switchLayout,
  undo,
  type BoxChange,
  type Model,
} from "./model";
import { Panel, type PanelHooks } from "./panel";
import { pickIcon, promptText } from "./prompt";

const GAP = 12;
const ROW = 24;
const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : "");

interface Drag {
  id: string;
  mode: "move" | "resize";
  sx: number;
  sy: number;
  start: Box;
  cw: number;
  ch: number;
  dx: number;
  dy: number;
  el: HTMLElement;
}

export function mountView(host: HTMLElement, opts: { dialogs: DialogsApi; kinds?: readonly PanelKind[] }): () => void {
  const { dialogs } = opts;
  let dead = false;
  let model: Model | undefined;
  let kinds = new Map<string, PanelKind>((opts.kinds ?? []).map((k) => [k.id, k]));
  let presets: Preset[] = [];
  let unreadable = false;
  let loadError = "";
  let cols = COLS;
  let positions: Record<string, Box> = {};
  let drag: Drag | undefined;
  let sideOwner = "";
  let chain: Promise<void> = Promise.resolve();
  const panels = new Map<string, Panel>();

  // ---- scaffold
  const root = el("div", "db-fill nc-host-row");
  const main = el("div", "db-main");
  const banners = el("div", "nc-banners", { role: "status" });
  const head = el("header", "db-head");
  const tabs = el("div", "mk-tabs", { role: "tablist", "aria-label": S.layoutsLabel });
  const newBtn = iconButton("plus", S.newLayout);
  const layoutBtn = iconButton("more", S.layoutMenu);
  const addBtn = el("button", "nc-btn", { type: "button", "data-variant": "primary", "data-act": "add-panel" });
  addBtn.append(icon("plus"), S.addPanel);
  const countEl = el("span", "db-count");
  head.append(tabs, newBtn, layoutBtn, countEl);
  // The view's top bar: the shell adds pop-out and settings to `.nc-top-end`.
  const top = el("header", "nc-top");
  const topEnd = el("div", "nc-top-end");
  const sideBtn = iconButton("sidebar", S.sidePanel);
  sideBtn.setAttribute("aria-pressed", "false");
  sideBtn.title = `${S.sidePanel} (Ctrl+Alt+P)`;
  sideBtn.addEventListener("click", () => sideHost?.toggle());
  const connBtn = el("button", "nc-btn", { type: "button", "data-act": "connections", "data-size": "sm", "data-variant": "quiet" });
  connBtn.append(icon("link"), S.connections);
  connBtn.addEventListener("click", () => {
    let off: (() => void) | undefined;
    const dialog = modal({ title: S.connections, wide: true, onClose: () => off?.() });
    off = mountConnections(dialog.body);
  });
  topEnd.append(connBtn, sideBtn, addBtn);
  top.append(topEnd);
  const scroll = el("div", "db-scroll");
  const grid = el("div", "db-grid nc-arrange-grid");
  const emptyEl = el("div", "nc-empty db-empty");
  const emptyAdd = el("button", "nc-btn", { type: "button", "data-variant": "primary" }, S.addPanel);
  emptyEl.append(icon("dashboard"), el("h3", "", {}, S.emptyTitle), el("p", "", {}, S.emptyText), emptyAdd);
  emptyEl.hidden = true;
  const loadErr = el("div", "nc-empty db-loaderr", { role: "alert" });
  loadErr.hidden = true;
  const live = el("p", "nc-sr", { "aria-live": "polite" });
  scroll.append(grid, emptyEl, loadErr);
  main.append(banners, head, scroll);
  const sideEl = el("aside", "nc-host-side", { "aria-label": S.sideLabel });
  sideEl.hidden = true;
  root.append(main, sideEl, live);
  host.append(top, root);
  let sideHost: SideHost | undefined;
  try {
    sideHost = dialogs.mountSideHost(sideEl);
  } catch {
    sideHost = undefined;
  }
  sideHost?.onChange((open) => sideBtn.setAttribute("aria-pressed", String(open)));
  const onSideKey = (e: KeyboardEvent): void => {
    if (e.ctrlKey && e.altKey && e.key.toLowerCase() === "p") {
      e.preventDefault();
      sideHost?.toggle();
    }
  };
  document.addEventListener("keydown", onSideKey);

  const notice = (t: string): void => notify.notice(t);
  const say = (t: string): void => {
    live.textContent = t;
  };

  // ---- persistence
  function save(): Promise<void> {
    if (!model) return chain;
    const snapshot = structuredClone(model.state);
    chain = chain.then(async () => {
      try {
        adoptRefs(snapshot, await api.layouts.save(snapshot));
      } catch (e) {
        notice(S.saveFailed(messageOf(e)));
      }
    });
    return chain;
  }

  /**
   * A save copies the secrets of a duplicated, moved or preset panel to the panel's own vault ref. Takes those refs
   * over, so a later save does not copy the source's secret over the panel's again. A value changed meanwhile stays.
   */
  function adoptRefs(sent: LayoutState, stored: LayoutState | undefined): void {
    if (!model) return;
    const refOf = (v: unknown): string => (v && typeof v === "object" && "$vault" in v ? String(v.$vault) : "");
    const itemIn = (s: LayoutState, layoutId: string, itemId: string) => s.layouts.find((l) => l.id === layoutId)?.items.find((i) => i.id === itemId);
    for (const l of stored?.layouts ?? []) {
      for (const it of l.items) {
        const before = itemIn(sent, l.id, it.id)?.config;
        const live = itemIn(model.state, l.id, it.id)?.config;
        if (!before || !live) continue;
        for (const [key, value] of Object.entries(it.config ?? {})) {
          if (refOf(value) && refOf(live[key]) && refOf(live[key]) === refOf(before[key])) live[key] = value;
        }
      }
    }
  }

  function commit(): void {
    render();
    void save();
    closeSideIfOrphan();
  }

  function closeSideIfOrphan(): void {
    if (sideOwner && model && !activeLayout(model).items.some((i) => i.id === sideOwner)) {
      sideHost?.close();
      sideOwner = "";
    }
  }

  // ---- load
  async function load(): Promise<void> {
    loadError = "";
    loadErr.hidden = true;
    try {
      const [k, l] = await Promise.all([opts.kinds ? Promise.resolve([...opts.kinds]) : api.kinds(), api.layouts.get()]);
      if (dead) return;
      kinds = new Map(k.map((x) => [x.id, x]));
      const st: LayoutState = l.state?.layouts?.length ? l.state : emptyState(S.defaultLayoutName);
      model = newModel(st);
      unreadable = !!l.unreadable;
      presets = await api.presets.get().catch(() => []);
      if (dead) return;
    } catch (e) {
      if (dead) return;
      loadError = messageOf(e) || S.loadFailed;
    }
    render();
  }

  async function reloadPresets(): Promise<void> {
    presets = await api.presets.get().catch(() => presets);
  }

  // ---- render
  function calcCols(): number {
    const w = scroll.clientWidth - 32;
    if (!(w > 0)) return COLS;
    return w >= 1000 ? 12 : w >= 600 ? 6 : 1;
  }

  function render(): void {
    if (dead) return;
    renderTabs();
    renderBanners();
    renderGrid();
  }

  function renderBanners(): void {
    banners.replaceChildren();
    if (!unreadable) return;
    const b = el("div", "nc-banner nc-tone-warn", { role: "status" });
    const text = el("div", "nc-banner-text");
    text.append(el("strong", "", {}, S.brokenBanner), document.createTextNode(" "), el("span", "", {}, S.brokenText));
    b.append(icon("alert"), text);
    banners.append(b);
  }

  function renderTabs(): void {
    const hadFocus = tabs.contains(document.activeElement);
    tabs.replaceChildren();
    const layouts = model?.state.layouts ?? [];
    const active = model?.state.active;
    for (const l of layouts) {
      const t = el("button", "nc-tab", {
        role: "tab",
        type: "button",
        "data-layout": l.id,
        "aria-selected": String(l.id === active),
        tabindex: l.id === active ? "0" : "-1",
      });
      t.textContent = l.name;
      tabs.append(t);
    }
    newBtn.disabled = !model || layouts.length >= MAX_LAYOUTS;
    newBtn.title = layouts.length >= MAX_LAYOUTS ? S.atMostLayouts : S.newLayout;
    layoutBtn.disabled = !model;
    if (hadFocus) tabs.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }

  function renderGrid(): void {
    if (!model) {
      grid.hidden = true;
      emptyEl.hidden = true;
      countEl.textContent = "";
      addBtn.disabled = true;
      loadErr.hidden = !loadError;
      loadErr.replaceChildren();
      if (loadError) {
        const retry = el("button", "nc-btn", { type: "button" }, S.retry);
        retry.addEventListener("click", () => void load());
        loadErr.append(icon("alert"), el("h3", "", {}, S.loadFailed), el("p", "", {}, loadError), retry);
      }
      return;
    }
    loadErr.hidden = true;
    const l = activeLayout(model);
    cols = calcCols();
    grid.dataset.cols = String(cols);
    if (cols < COLS) grid.dataset.nodrag = "";
    else delete grid.dataset.nodrag;
    positions = place(l.items, cols);
    const byId = new Map(l.items.map((i) => [i.id, i]));
    for (const [id, p] of [...panels]) {
      if (byId.get(id) !== p.item) {
        io?.unobserve(p.el);
        p.destroy();
        panels.delete(id);
      }
    }
    for (const it of l.items) {
      let p = panels.get(it.id);
      if (!p) {
        p = new Panel(it, kinds.get(it.kind), hooks);
        panels.set(it.id, p);
        io?.observe(p.el);
      }
      if (p.el.parentElement !== grid) grid.append(p.el);
      p.sync(positions[it.id]);
    }
    grid.hidden = l.items.length === 0;
    emptyEl.hidden = l.items.length > 0;
    countEl.textContent = S.panelCount(l.items.length) + (cols < COLS ? S.editWide : "");
    addBtn.disabled = emptyAdd.disabled = l.items.length >= MAX_ITEMS;
    addBtn.title = l.items.length >= MAX_ITEMS ? S.layoutFull : "";
  }

  function relayout(items: LayoutItem[], fixed: string): void {
    positions = place(items, cols, fixed);
    for (const it of items) {
      const p = positions[it.id];
      if (p) panels.get(it.id)?.sync(p);
    }
  }

  // ---- visibility (offscreen pause)
  const io: IntersectionObserver | undefined =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(
          (entries) => {
            for (const e of entries) panels.get((e.target as HTMLElement).dataset.id ?? "")?.setVisible(e.isIntersecting);
          },
          { root: scroll, rootMargin: "40px" },
        )
      : undefined;
  const ro: ResizeObserver | undefined =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          if (model && calcCols() !== cols) renderGrid();
        })
      : undefined;
  ro?.observe(scroll);

  // ---- panel hooks
  const hooks: PanelHooks = {
    collapse(id) {
      if (!model) return;
      const it = findItem(model, id);
      if (!it) return;
      setCollapsed(model, id, !it.collapsed);
      commit();
    },
    menu(panel, anchor) {
      openMenuAt(panelMenu(panel), anchor);
    },
    openConfig: (panel) => void configure(panel),
    openSide(panel, type, arg) {
      if (!sideHost) return;
      sideOwner = panel.item.id;
      sideHost.open(type, arg, {
        config: panel.config,
        act: (source, action, payload) => api.action(source, action, panel.config, payload),
      });
    },
    async saveConfig(id, patch) {
      if (!model) return;
      mergeConfig(model, id, patch);
      await save();
    },
    openSettings: () => go("settings", { page: "dashboard" }),
  };

  async function configure(panel: Panel): Promise<void> {
    if (!model || !panel.kind) return;
    const cfg = await dialogs.configure(panel.item, panel.kind, activeLayout(model).id);
    if (!cfg || !model || dead) return;
    replaceConfig(model, panel.item.id, cfg);
    panel.reconfigure();
    commit();
  }

  // ---- menus
  function panelMenu(panel: Panel): MenuEntry[] {
    const m = model!;
    const it = panel.item;
    const kind = panel.kind;
    const l = activeLayout(m);
    const others = m.state.layouts.filter((x) => x.id !== l.id);
    const why = (t: (typeof others)[number]): string => {
      const b = blockedOn(t, kind, it.kind);
      return b === "single" ? S.alreadyThere(panel.defaultTitle) : b === "full" ? S.targetFull : "";
    };
    const move = (t: (typeof others)[number]) => ({
      label: others.length === 1 ? S.menuMoveTo(t.name) : t.name,
      icon: "arrow-right",
      disabled: !!why(t),
      hint: why(t) || undefined,
      run: () => {
        if (moveToLayout(m, it.id, t.id)) {
          commit();
          notice(S.moved(t.name));
        }
      },
    });
    const entries: MenuEntry[] = [];
    if (panel.hasSource) entries.push({ label: S.menuRefresh, icon: "refresh", run: () => void panel.refresh() });
    if (kind?.fields.length) entries.push({ label: S.menuConfigure, icon: "settings", run: () => void configure(panel) });
    entries.push(
      { label: S.menuRename, icon: "pencil", run: () => void renamePanel(panel) },
      { label: S.menuIcon, icon: panel.iconName, run: () => void changeIcon(panel) },
      { label: it.collapsed ? S.expand : S.collapse, icon: it.collapsed ? "chevron-down" : "chevron-right", run: () => hooks.collapse(it.id) },
      {
        label: S.menuPreset,
        icon: "save",
        disabled: presets.length >= MAX_PRESETS,
        hint: presets.length >= MAX_PRESETS ? S.presetLimit : undefined,
        run: () => void savePreset(panel),
      },
    );
    for (const x of panel.extraMenu()) {
      entries.push({ label: x.label, danger: x.danger, disabled: x.disabled, run: x.run });
    }
    if (others.length === 1) entries.push(move(others[0]!));
    else if (others.length > 1) entries.push({ group: S.menuMoveGroup }, ...others.map(move));
    entries.push({ sep: true }, { label: S.menuRemove, icon: "trash", danger: true, run: () => remove(panel) });
    return entries;
  }

  function remove(panel: Panel): void {
    if (!model || !removeItem(model, panel.item.id)) return;
    const title = panel.title;
    commit();
    notice(S.removed(title));
  }

  async function renamePanel(panel: Panel): Promise<void> {
    if (!model) return;
    const v = await promptText({ title: S.renamePanelTitle, body: S.renamePanelBody, value: panel.title, max: 60, ok: S.rename });
    if (v === undefined || !model) return;
    if (setTitle(model, panel.item.id, v, panel.defaultTitle)) commit();
  }

  async function changeIcon(panel: Panel): Promise<void> {
    if (!model) return;
    const v = await pickIcon(panel.item.icon ?? "");
    if (v === undefined || !model) return;
    if (setIcon(model, panel.item.id, v)) commit();
  }

  async function savePreset(panel: Panel): Promise<void> {
    const v = await promptText({
      title: S.presetTitle,
      body: S.presetBody,
      value: panel.title,
      max: 40,
      ok: S.save,
      validate: (x) => (x ? "" : S.enterName),
    });
    if (v === undefined) return;
    const it = panel.item;
    const p: Preset = { id: nextLayoutId(presets, "preset"), name: v, kind: it.kind, w: it.w, h: it.h };
    if (it.config) p.config = structuredClone(it.config);
    if (it.title) p.title = it.title;
    if (it.icon) p.icon = it.icon;
    try {
      presets = await api.presets.save([...presets, p]);
      notice(S.presetSaved);
    } catch (e) {
      notice(messageOf(e) || S.presetsFailed);
    }
  }

  // ---- layouts
  function layoutMenuEntries(): MenuEntry[] {
    const m = model!;
    const count = m.state.layouts.length;
    return [
      {
        label: S.duplicate,
        icon: "copy",
        disabled: count >= MAX_LAYOUTS,
        hint: count >= MAX_LAYOUTS ? S.atMostHint : undefined,
        run: () => {
          if (duplicateLayout(m)) commit();
        },
      },
      { label: S.renameLayout, icon: "pencil", run: () => void renameActiveLayout() },
      { sep: true },
      {
        label: S.deleteLayout,
        icon: "trash",
        danger: true,
        disabled: count <= 1,
        hint: count <= 1 ? S.lastLayout : undefined,
        run: () => void deleteActiveLayout(),
      },
    ];
  }

  async function renameActiveLayout(): Promise<void> {
    if (!model) return;
    const v = await promptText({
      title: S.renameLayout,
      value: activeLayout(model).name,
      max: 40,
      ok: S.rename,
      label: S.layoutNameLabel,
      validate: (x) => (x ? "" : S.enterName),
    });
    if (v === undefined || !model) return;
    renameLayout(model, v);
    commit();
  }

  async function deleteActiveLayout(): Promise<void> {
    if (!model || model.state.layouts.length <= 1) return;
    const r = await ask.confirm({ title: S.deleteLayoutTitle(activeLayout(model).name), message: S.deleteLayoutBody, ok: S.delete, danger: true });
    if (!r.ok || !model) return;
    if (deleteLayout(model)) commit();
  }

  async function newLayoutFlow(): Promise<void> {
    if (!model || model.state.layouts.length >= MAX_LAYOUTS) return;
    const v = await promptText({
      title: S.newLayoutTitle,
      value: S.newLayoutDefault,
      max: 40,
      ok: S.create,
      label: S.layoutNameLabel,
      validate: (x) => (x ? "" : S.enterName),
    });
    if (v === undefined || !model) return;
    if (addLayout(model, v)) commit();
  }

  function pickLayout(id: string): void {
    if (!model || !switchLayout(model, id)) return;
    commit();
  }

  tabs.addEventListener("click", (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-layout]");
    if (t) pickLayout(t.dataset.layout!);
  });
  tabs.addEventListener("contextmenu", (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-layout]");
    if (!t || !model) return;
    e.preventDefault();
    pickLayout(t.dataset.layout!);
    openMenu(layoutMenuEntries(), (e as MouseEvent).clientX, (e as MouseEvent).clientY);
  });
  tabs.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const list = [...tabs.querySelectorAll<HTMLElement>("[data-layout]")];
    const i = list.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const n = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + list.length) % list.length;
    e.preventDefault();
    pickLayout(list[n]!.dataset.layout!);
    tabs.querySelectorAll<HTMLElement>("[data-layout]")[n]?.focus();
  });
  newBtn.addEventListener("click", () => void newLayoutFlow());
  layoutBtn.addEventListener("click", () => model && openMenuAt(layoutMenuEntries(), layoutBtn));

  // ---- add panel
  async function addPanelFlow(): Promise<void> {
    if (!model) return;
    const l = activeLayout(model);
    if (l.items.length >= MAX_ITEMS) return;
    const offered = [...kinds.values()].filter((k) => !blockedOn(l, k, k.id));
    const r = await dialogs.addPanel(offered);
    if (!r || !model || dead) return;
    await reloadPresets();
    const preset = r.presetId ? presets.find((p) => p.id === r.presetId) : undefined;
    const it = addItem(model, r.kind, {
      config: r.config ?? preset?.config,
      title: preset?.title,
      icon: preset?.icon,
      w: preset?.w,
      h: preset?.h,
    });
    if (!it) {
      notice(S.cannotAdd);
      return;
    }
    commit();
    panels.get(it.id)?.el.scrollIntoView?.({ block: "nearest" });
    notice(S.added(it.title || kindTitle(it.kind)));
  }
  addBtn.addEventListener("click", () => void addPanelFlow());
  emptyAdd.addEventListener("click", () => void addPanelFlow());

  // ---- drag, resize, keyboard, undo
  function cell(): { cw: number; ch: number } {
    const r = grid.getBoundingClientRect();
    return { cw: (r.width + GAP) / cols, ch: ROW + GAP };
  }

  function changeFor(d: Drag): BoxChange {
    return d.mode === "move" ? { mode: "move", dx: d.dx, dy: d.dy } : { mode: "resize", dw: d.dx, dh: d.dy };
  }

  function preview(d: Drag): void {
    if (!model) return;
    const items = activeLayout(model).items;
    const kind = kinds.get(findItem(model, d.id)?.kind ?? "");
    const probe = structuredClone(items);
    const t = probe.find((i) => i.id === d.id);
    if (!t) return;
    const c = changeFor(d);
    const w = c.mode === "resize" ? Math.max(Math.max(1, kind?.size.minW ?? 1), Math.min(COLS - d.start.x, d.start.w + c.dw)) : d.start.w;
    const h = c.mode === "resize" ? Math.max(Math.max(2, kind?.size.minH ?? 2), d.start.h + c.dh) : d.start.h;
    t.x = c.mode === "move" ? Math.max(0, Math.min(COLS - d.start.w, d.start.x + c.dx)) : d.start.x;
    t.y = c.mode === "move" ? Math.max(0, d.start.y + c.dy) : d.start.y;
    t.w = w;
    t.h = h;
    relayout(probe, d.id);
  }

  grid.addEventListener("pointerdown", (e) => {
    const pe = e as PointerEvent;
    if (!model || cols < COLS || pe.button) return;
    const t = pe.target as HTMLElement;
    const hdr = t.closest("header[data-drag]");
    const rz = t.closest("[data-resize]");
    if ((!hdr && !rz) || t.closest("button")) return;
    const pel = t.closest<HTMLElement>(".db-panel");
    const id = pel?.dataset.id;
    const start = id ? positions[id] : undefined;
    if (!pel || !id || !start) return;
    const { cw, ch } = cell();
    drag = { id, mode: rz ? "resize" : "move", sx: pe.clientX, sy: pe.clientY, start: { ...start }, cw, ch, dx: 0, dy: 0, el: pel };
    try {
      pel.setPointerCapture?.(pe.pointerId);
    } catch {
      // capture is best effort
    }
    pel.dataset.moving = "";
    grid.dataset.drag = "";
    pe.preventDefault();
  });
  grid.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const pe = e as PointerEvent;
    drag.dx = Math.round((pe.clientX - drag.sx) / drag.cw) || 0;
    drag.dy = Math.round((pe.clientY - drag.sy) / drag.ch) || 0;
    preview(drag);
  });
  const endDrag = (): void => {
    const d = drag;
    if (!d || !model) return;
    drag = undefined;
    delete d.el.dataset.moving;
    delete grid.dataset.drag;
    const kind = kinds.get(findItem(model, d.id)?.kind ?? "");
    if (changeBox(model, d.id, d.start, changeFor(d), kind)) commit();
    else renderGrid();
  };
  grid.addEventListener("pointerup", endDrag);
  grid.addEventListener("pointercancel", endDrag);

  grid.addEventListener("keydown", (e) => {
    const h = (e.target as HTMLElement).closest<HTMLElement>("header[data-drag]");
    if (!h || !model || !e.altKey || cols < COLS || !e.key.startsWith("Arrow")) return;
    const id = h.closest<HTMLElement>(".db-panel")?.dataset.id;
    const it = id ? findItem(model, id) : undefined;
    const start = id ? positions[id] : undefined;
    if (!it || !id || !start) return;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const [dx, dy] = arrows[e.key] ?? [0, 0];
    e.preventDefault();
    const change: BoxChange = e.shiftKey ? { mode: "resize", dw: dx, dh: dy } : { mode: "move", dx, dy };
    if (changeBox(model, id, { ...start }, change, kinds.get(it.kind))) {
      commit();
      h.focus();
      say(S.movedTo(panels.get(id)?.title ?? it.kind, it.x + 1, it.y + 1, it.w, it.h));
    }
  });

  const onUndoKey = (e: KeyboardEvent): void => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
    if (e.defaultPrevented || !root.isConnected || root.getClientRects().length === 0) return;
    const t = e.target as HTMLElement;
    if (t.matches?.("input,textarea,select,[contenteditable]") || t.closest?.("dialog,[data-keys-own]")) return;
    if (document.querySelector("dialog[open]")) return;
    e.preventDefault();
    if (!model) return;
    if (undo(model)) {
      commit();
      notice(S.undone);
    } else notice(S.nothingToUndo);
  };
  document.addEventListener("keydown", onUndoKey);

  void load();
  render();

  return () => {
    dead = true;
    document.removeEventListener("keydown", onUndoKey);
    document.removeEventListener("keydown", onSideKey);
    closeMenu();
    io?.disconnect();
    ro?.disconnect();
    for (const p of panels.values()) p.destroy();
    panels.clear();
    try {
      sideHost?.destroy();
    } catch {
      // the side host is torn down with the view
    }
    top.remove();
    root.remove();
  };
}
