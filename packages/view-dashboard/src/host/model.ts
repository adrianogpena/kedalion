import type { LayoutState } from "@kedalion/contract/dashboard";
import type { LayoutItem, PanelConfig, PanelKind } from "../types";
import { COLS, MAX_ITEMS, MAX_LAYOUTS, UNDO_MAX, firstFree, moveBox, nextId, nextLayoutId, place, resizeBox, type Box } from "./grid";

type Layout = LayoutState["layouts"][number];

export interface UndoEntry {
  layoutId: string;
  run(): void;
}

/** The layout state plus the memory-only undo stack (20 entries, each reverses one operation). */
export interface Model {
  state: LayoutState;
  undo: UndoEntry[];
}

export const emptyState = (name: string): LayoutState => ({ active: "default", layouts: [{ id: "default", name, items: [] }] });

export const newModel = (state: LayoutState): Model => ({ state: structuredClone(state), undo: [] });

export function activeLayout(m: Model): Layout {
  return m.state.layouts.find((l) => l.id === m.state.active) ?? m.state.layouts[0]!;
}

export const layoutById = (m: Model, id: string): Layout | undefined => m.state.layouts.find((l) => l.id === id);

export function pushUndo(m: Model, layoutId: string, run: () => void): void {
  m.undo.push({ layoutId, run });
  if (m.undo.length > UNDO_MAX) m.undo.shift();
}

/** Reverses the last operation whose layout still exists; false when nothing could be undone. */
export function undo(m: Model): boolean {
  for (;;) {
    const e = m.undo.pop();
    if (!e) return false;
    if (!layoutById(m, e.layoutId)) continue;
    m.state.active = e.layoutId;
    e.run();
    return true;
  }
}

export const findItem = (m: Model, id: string): LayoutItem | undefined => activeLayout(m).items.find((i) => i.id === id);

export const canAdd = (l: Layout): boolean => l.items.length < MAX_ITEMS;

export const allowsMore = (kind: PanelKind | undefined): boolean => kind?.allowMultiple !== false;

/** Why `kind` cannot be put on `l` ("" when it can). */
export function blockedOn(l: Layout, kind: PanelKind | undefined, kindId: string): "" | "full" | "single" {
  if (l.items.length >= MAX_ITEMS) return "full";
  if (!allowsMore(kind) && l.items.some((i) => i.kind === kindId)) return "single";
  return "";
}

export interface AddOptions {
  config?: PanelConfig;
  title?: string;
  icon?: string;
  w?: number;
  h?: number;
}

export function addItem(m: Model, kind: PanelKind, o: AddOptions = {}): LayoutItem | undefined {
  const l = activeLayout(m);
  if (blockedOn(l, kind, kind.id)) return undefined;
  const w = Math.min(COLS, Math.max(o.w ?? kind.size.w, kind.size.minW, 1));
  const h = Math.max(o.h ?? kind.size.h, kind.size.minH, 2);
  const it: LayoutItem = { id: nextId(l.items, kind.id), kind: kind.id, x: 0, y: 0, w, h };
  if (o.config && Object.keys(o.config).length) it.config = structuredClone(o.config);
  if (o.title) it.title = o.title;
  if (o.icon) it.icon = o.icon;
  Object.assign(it, firstFree(l.items, w, h));
  l.items.push(it);
  const lid = l.id;
  pushUndo(m, lid, () => {
    const t = layoutById(m, lid);
    if (t) t.items = t.items.filter((x) => x.id !== it.id);
  });
  return it;
}

export function removeItem(m: Model, id: string): LayoutItem | undefined {
  const l = activeLayout(m);
  const idx = l.items.findIndex((i) => i.id === id);
  if (idx < 0) return undefined;
  const [it] = l.items.splice(idx, 1);
  const lid = l.id;
  pushUndo(m, lid, () => {
    const t = layoutById(m, lid);
    if (t) t.items.splice(Math.min(idx, t.items.length), 0, it!);
  });
  return it;
}

export function moveToLayout(m: Model, id: string, targetId: string): LayoutItem | undefined {
  const from = activeLayout(m);
  const target = layoutById(m, targetId);
  const it = from.items.find((i) => i.id === id);
  if (!it || !target || target === from) return undefined;
  const copy: LayoutItem = structuredClone({ ...it, x: 0, y: 0 });
  if (target.items.some((i) => i.id === copy.id)) copy.id = nextId(target.items, copy.kind);
  Object.assign(copy, firstFree(target.items, copy.w, copy.h));
  target.items.push(copy);
  from.items = from.items.filter((i) => i !== it);
  const fromId = from.id;
  pushUndo(m, fromId, () => {
    const t = layoutById(m, targetId);
    const src = layoutById(m, fromId);
    if (t) t.items = t.items.filter((x) => x !== copy);
    if (src) src.items.push(it);
  });
  return copy;
}

/** Writes the settled positions back into the items (collapsed panels keep theirs). */
export function settle(items: LayoutItem[], fixedId?: string, cols = COLS): void {
  const pos = place(items, cols, fixedId);
  for (const i of items) {
    const p = pos[i.id];
    if (p && !i.collapsed) {
      i.x = p.x;
      i.y = p.y;
    }
  }
}

export type BoxChange = { mode: "move"; dx: number; dy: number } | { mode: "resize"; dw: number; dh: number };

/** Applies a move or resize from `start` (clamped), settles the layout and records one undo entry when something changed. */
export function changeBox(m: Model, id: string, start: Box, change: BoxChange, kind: PanelKind | undefined): boolean {
  const l = activeLayout(m);
  const it = l.items.find((i) => i.id === id);
  if (!it) return false;
  const before = { x: it.x, y: it.y, w: it.w, h: it.h };
  const next =
    change.mode === "move"
      ? moveBox(start, change.dx, change.dy)
      : resizeBox(start, change.dw, change.dh, { minW: kind?.size.minW ?? 1, minH: kind?.size.minH ?? 2 });
  Object.assign(it, next);
  settle(l.items, id);
  const moved = before.x !== it.x || before.y !== it.y || before.w !== it.w || before.h !== it.h;
  if (!moved) return false;
  const lid = l.id;
  pushUndo(m, lid, () => {
    const t = layoutById(m, lid)?.items.find((x) => x.id === id);
    if (t) Object.assign(t, before);
  });
  return true;
}

export function setTitle(m: Model, id: string, title: string, defaultTitle: string): boolean {
  const it = findItem(m, id);
  if (!it) return false;
  const was = it.title;
  const next = title === defaultTitle ? undefined : title;
  if (next === was) return false;
  const lid = activeLayout(m).id;
  assign(it, "title", next);
  pushUndo(m, lid, () => {
    const t = layoutById(m, lid)?.items.find((x) => x.id === id);
    if (t) assign(t, "title", was);
  });
  return true;
}

export function setIcon(m: Model, id: string, icon: string): boolean {
  const it = findItem(m, id);
  if (!it || (it.icon ?? "") === icon) return false;
  const was = it.icon;
  const lid = activeLayout(m).id;
  assign(it, "icon", icon || undefined);
  pushUndo(m, lid, () => {
    const t = layoutById(m, lid)?.items.find((x) => x.id === id);
    if (t) assign(t, "icon", was);
  });
  return true;
}

function assign(it: LayoutItem, key: "title" | "icon", value: string | undefined): void {
  if (value === undefined) delete it[key];
  else it[key] = value;
}

/** Collapse and config edits are not undoable (a later undo never restores them). */
export function setCollapsed(m: Model, id: string, collapsed: boolean): void {
  const it = findItem(m, id);
  if (!it) return;
  if (collapsed) it.collapsed = true;
  else delete it.collapsed;
}

export function mergeConfig(m: Model, id: string, patch: PanelConfig): void {
  const it = findItem(m, id);
  if (it) it.config = { ...(it.config ?? {}), ...structuredClone(patch) };
}

export function replaceConfig(m: Model, id: string, config: PanelConfig): void {
  const it = findItem(m, id);
  if (it) it.config = structuredClone(config);
}

export function addLayout(m: Model, name: string): Layout | undefined {
  if (m.state.layouts.length >= MAX_LAYOUTS) return undefined;
  const l: Layout = { id: nextLayoutId(m.state.layouts), name, items: [] };
  m.state.layouts.push(l);
  m.state.active = l.id;
  return l;
}

export function duplicateLayout(m: Model): Layout | undefined {
  if (m.state.layouts.length >= MAX_LAYOUTS) return undefined;
  const src = activeLayout(m);
  const c = structuredClone(src);
  c.name = `${src.name} copy`.slice(0, 40);
  c.id = nextLayoutId(m.state.layouts);
  m.state.layouts.push(c);
  m.state.active = c.id;
  return c;
}

export function renameLayout(m: Model, name: string): void {
  activeLayout(m).name = name;
}

/** The last layout cannot be deleted; deleting the active one activates the first. */
export function deleteLayout(m: Model): boolean {
  if (m.state.layouts.length <= 1) return false;
  const id = m.state.active;
  m.state.layouts = m.state.layouts.filter((l) => l.id !== id);
  m.state.active = m.state.layouts[0]!.id;
  return true;
}

export function switchLayout(m: Model, id: string): boolean {
  if (m.state.active === id || !layoutById(m, id)) return false;
  m.state.active = id;
  return true;
}
