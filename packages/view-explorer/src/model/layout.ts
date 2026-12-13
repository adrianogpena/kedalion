/**
 * Pure tab and pane layout (explorer.md L165-182). Generic over the route type R. Every function
 * returns a new layout, or the same object when nothing changed (the view compares by identity).
 */
import type { CloseMode, Layout, Pane, SplitNode, Tab } from "../types";

export const MAX_PANES = 4;
export const MAX_DEPTH = 4;
const MAX_HISTORY = 50;

let counter = 0;
function uid(prefix: string): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

export function newTab<R>(route: R): Tab<R> {
  return { id: uid("t"), route, back: [], forward: [] };
}

export function singlePane<R>(tab: Tab<R>): Layout<R> {
  const pane: Pane<R> = { id: uid("p"), tabs: [tab], active: tab.id };
  return { panes: [pane], focused: pane.id };
}

export function focusedPane<R>(layout: Layout<R>): Pane<R> {
  return (layout.panes.find((p) => p.id === layout.focused) ?? layout.panes[0])!;
}

export function activeTab<R>(layout: Layout<R>): Tab<R> {
  const pane = focusedPane(layout);
  return (pane.tabs.find((t) => t.id === pane.active) ?? pane.tabs[0])!;
}

export function findTab<R>(layout: Layout<R>, tabId: string): Tab<R> | undefined {
  for (const p of layout.panes) {
    const t = p.tabs.find((x) => x.id === tabId);
    if (t) return t;
  }
  return undefined;
}

const paneOf = <R>(layout: Layout<R>, tabId: string): Pane<R> | undefined =>
  layout.panes.find((p) => p.tabs.some((t) => t.id === tabId));

const equal = (n: number) => Array.from({ length: n }, () => 1 / n);

/** The pane arrangement; a layout without `tree` is one row of its panes. */
export function layoutTree<R>(layout: Layout<R>): SplitNode {
  if (layout.tree) return layout.tree;
  if (layout.panes.length === 1) return { pane: layout.panes[0]!.id };
  return { dir: "row", children: layout.panes.map((p) => ({ pane: p.id })), sizes: equal(layout.panes.length) };
}

/**
 * Drops the panes not in `keep`: their size goes to the remaining siblings in proportion, a split
 * left with one child becomes that child, and a child split in the parent's direction merges into it.
 */
export function pruneTree(node: SplitNode, keep: Set<string>): SplitNode | null {
  if ("pane" in node) return keep.has(node.pane) ? node : null;
  const children: SplitNode[] = [];
  const sizes: number[] = [];
  let changed = false;
  node.children.forEach((child, i) => {
    const kept = pruneTree(child, keep);
    if (kept !== child) changed = true;
    if (!kept) return;
    if (!("pane" in kept) && kept.dir === node.dir) {
      changed = true;
      children.push(...kept.children);
      sizes.push(...kept.sizes.map((s) => s * node.sizes[i]!));
    } else {
      children.push(kept);
      sizes.push(node.sizes[i]!);
    }
  });
  if (!changed) return node;
  if (!children.length) return null;
  if (children.length === 1) return children[0]!;
  const sum = sizes.reduce((a, b) => a + b, 0);
  return { dir: node.dir, children, sizes: sizes.map((s) => s / sum) };
}

/** `layout` with `panes`; its tree loses the panes that are gone, a layout without a tree stays without. */
function withPanes<R>(layout: Layout<R>, panes: Pane<R>[], focused: string): Layout<R> {
  const tree = layout.tree && pruneTree(layout.tree, new Set(panes.map((p) => p.id)));
  return tree ? { panes, focused, tree } : { panes, focused };
}

function mapTab<R>(layout: Layout<R>, tabId: string, fn: (t: Tab<R>) => Tab<R>): Layout<R> {
  const tab = findTab(layout, tabId);
  if (!tab) return layout;
  const next = fn(tab);
  if (next === tab) return layout;
  return {
    ...layout,
    panes: layout.panes.map((p) => (p.tabs.includes(tab) ? { ...p, tabs: p.tabs.map((t) => (t === tab ? next : t)) } : p)),
  };
}

function sameRoute<R>(a: R, b: R): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Changes what a tab shows, recording the previous route for Back. */
export function navigate<R>(layout: Layout<R>, tabId: string, route: R, opts: { replace?: boolean } = {}): Layout<R> {
  return mapTab(layout, tabId, (t) => {
    if (sameRoute(route, t.route)) return t;
    if (opts.replace) return { ...t, route };
    return { ...t, route, back: [...t.back, t.route].slice(-MAX_HISTORY), forward: [] };
  });
}

/** Marks a tab dirty or clean; editing pins a preview tab. */
export function setDirty<R>(layout: Layout<R>, tabId: string, dirty: boolean): Layout<R> {
  const tab = findTab(layout, tabId);
  if (!tab || Boolean(tab.dirty) === dirty) return layout;
  return mapTab(layout, tabId, ({ preview, ...rest }) => ({ ...rest, dirty, ...(!dirty && preview ? { preview } : {}) }));
}

/** Makes a tab a preview tab, or a regular one. */
export function setPreview<R>(layout: Layout<R>, tabId: string, preview: boolean): Layout<R> {
  if (Boolean(findTab(layout, tabId)?.preview) === preview) return layout;
  return mapTab(layout, tabId, ({ preview: _preview, ...rest }) => (preview ? { ...rest, preview: true } : rest));
}

/** Turns a preview tab into a regular one. */
export function pinTab<R>(layout: Layout<R>, tabId: string): Layout<R> {
  return setPreview(layout, tabId, false);
}

/** The tabs of the pane holding `tabId` that a close command removes. */
export function tabsToClose<R>(layout: Layout<R>, tabId: string, mode: CloseMode): Tab<R>[] {
  const pane = paneOf(layout, tabId);
  if (!pane) return [];
  const at = pane.tabs.findIndex((x) => x.id === tabId);
  switch (mode) {
    case "one":
      return [pane.tabs[at]!];
    case "others":
      return pane.tabs.filter((x) => x.id !== tabId);
    case "right":
      return pane.tabs.slice(at + 1);
    case "saved":
      return pane.tabs.filter((x) => !x.dirty);
    case "all":
      return pane.tabs;
  }
}

/** Closes a tab; an emptied pane disappears, and the last tab is replaced by `fallback`. */
export function closeTab<R>(layout: Layout<R>, tabId: string, fallback: () => Tab<R>): Layout<R> {
  if (!findTab(layout, tabId)) return layout;
  const panes: Pane<R>[] = [];
  let focused = layout.focused;
  for (const p of layout.panes) {
    const idx = p.tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) {
      panes.push(p);
      continue;
    }
    const tabs = p.tabs.filter((t) => t.id !== tabId);
    if (!tabs.length) {
      if (focused === p.id) focused = "";
      continue;
    }
    const active = p.active === tabId ? tabs[Math.min(idx, tabs.length - 1)]!.id : p.active;
    panes.push({ ...p, tabs, active });
  }
  if (!panes.length) return singlePane(fallback());
  if (!panes.some((p) => p.id === focused)) focused = panes[panes.length - 1]!.id;
  return withPanes(layout, panes, focused);
}

/** Closes several tabs in order; see `closeTab`. */
export function closeTabs<R>(layout: Layout<R>, tabIds: string[], fallback: () => Tab<R>): Layout<R> {
  return tabIds.reduce((next, id) => closeTab(next, id, fallback), layout);
}

/**
 * Maps every route, the histories included (after a rename, move or delete). null closes the tab,
 * or drops the history entry. `fallback` replaces the last tab, as in `closeTab`.
 */
export function rewriteRoutes<R>(layout: Layout<R>, fn: (r: R) => R | null, fallback: () => Tab<R>): Layout<R> {
  const closed: string[] = [];
  let changed = false;
  const history = (list: R[]) => {
    let same = true;
    const out: R[] = [];
    for (const old of list) {
      const next = fn(old);
      if (next !== null && sameRoute(next, old)) out.push(old);
      else {
        same = false;
        if (next !== null) out.push(next);
      }
    }
    return same ? list : out;
  };
  const panes = layout.panes.map((p) => {
    let touched = false;
    const tabs = p.tabs.map((t) => {
      const next = fn(t.route);
      if (next === null) {
        closed.push(t.id);
        return t;
      }
      const route = sameRoute(next, t.route) ? t.route : next;
      const back = history(t.back);
      const forward = history(t.forward);
      if (route === t.route && back === t.back && forward === t.forward) return t;
      touched = changed = true;
      return { ...t, route, back, forward };
    });
    return touched ? { ...p, tabs } : p;
  });
  return closeTabs(changed ? { ...layout, panes } : layout, closed, fallback);
}

export function goBack<R>(layout: Layout<R>, tabId: string): Layout<R> {
  return mapTab(layout, tabId, (t) => {
    if (!t.back.length) return t;
    return { ...t, route: t.back[t.back.length - 1]!, back: t.back.slice(0, -1), forward: [t.route, ...t.forward] };
  });
}

export function goForward<R>(layout: Layout<R>, tabId: string): Layout<R> {
  return mapTab(layout, tabId, (t) => {
    if (!t.forward.length) return t;
    return { ...t, route: t.forward[0]!, back: [...t.back, t.route], forward: t.forward.slice(1) };
  });
}

export function activate<R>(layout: Layout<R>, paneId: string, tabId: string): Layout<R> {
  const pane = layout.panes.find((p) => p.id === paneId);
  if (!pane || !pane.tabs.some((t) => t.id === tabId)) return layout;
  if (layout.focused === paneId && pane.active === tabId) return layout;
  return {
    ...layout,
    focused: paneId,
    panes: layout.panes.map((p) => (p === pane && p.active !== tabId ? { ...p, active: tabId } : p)),
  };
}

/** Adds a tab next to the active one in the given pane (focused pane by default) and selects it. */
export function addTab<R>(layout: Layout<R>, tab: Tab<R>, paneId = layout.focused): Layout<R> {
  if (!layout.panes.some((p) => p.id === paneId)) return layout;
  return {
    ...layout,
    focused: paneId,
    panes: layout.panes.map((p) => {
      if (p.id !== paneId) return p;
      const at = p.tabs.findIndex((t) => t.id === p.active);
      const tabs = [...p.tabs];
      tabs.splice(at + 1, 0, tab);
      return { ...p, tabs, active: tab.id };
    }),
  };
}

/** Puts pane `added` next to pane `at` in direction `dir`: as a sibling when the parent split has that direction. */
function insertNext(node: SplitNode, at: string, added: string, dir: "row" | "column"): SplitNode {
  if ("pane" in node) return node.pane === at ? { dir, children: [node, { pane: added }], sizes: [0.5, 0.5] } : node;
  const i = node.children.findIndex((c) => "pane" in c && c.pane === at);
  if (i >= 0 && node.dir === dir) {
    const children = [...node.children];
    const sizes = [...node.sizes];
    children.splice(i + 1, 0, { pane: added });
    sizes.splice(i, 1, node.sizes[i]! / 2, node.sizes[i]! / 2);
    return { ...node, children, sizes };
  }
  return { ...node, children: node.children.map((c) => insertNext(c, at, added, dir)) };
}

/**
 * Opens a copy of the tab in a new pane to the right of or below its pane (or in the next pane
 * when already at the limit).
 */
export function splitPane<R>(layout: Layout<R>, tabId: string, side: "right" | "down"): Layout<R> {
  const source = paneOf(layout, tabId);
  if (!source) return layout;
  const copy = newTab(findTab(layout, tabId)!.route);
  const at = layout.panes.indexOf(source);
  if (layout.panes.length >= MAX_PANES) return addTab(layout, copy, layout.panes[(at + 1) % layout.panes.length]!.id);
  const pane: Pane<R> = { id: uid("p"), tabs: [copy], active: copy.id };
  const panes = [...layout.panes];
  panes.splice(at + 1, 0, pane);
  const tree = insertNext(layoutTree(layout), source.id, pane.id, side === "right" ? "row" : "column");
  return { panes, focused: pane.id, tree };
}

/** Adds `tab` to the pane right of the focused one (a new pane when there is none and the limit allows; else the left neighbour). */
export function openBeside<R>(layout: Layout<R>, tab: Tab<R>): Layout<R> {
  const at = Math.max(0, layout.panes.findIndex((p) => p.id === layout.focused));
  if (at + 1 < layout.panes.length) return addTab(layout, tab, layout.panes[at + 1]!.id);
  if (layout.panes.length >= MAX_PANES) return addTab(layout, tab, layout.panes[Math.max(0, at - 1)]!.id);
  const pane: Pane<R> = { id: uid("p"), tabs: [tab], active: tab.id };
  const tree = insertNext(layoutTree(layout), layout.panes[at]!.id, pane.id, "row");
  return { panes: [...layout.panes, pane], focused: pane.id, tree };
}

/** Sets the sizes of the split at `path` (child indexes from the root); a wrong path, count or size changes nothing. */
export function resizeSplit<R>(layout: Layout<R>, path: number[], sizes: number[]): Layout<R> {
  if (!sizes.every((s) => Number.isFinite(s) && s > 0)) return layout;
  const sum = sizes.reduce((a, b) => a + b, 0);
  const next = Math.abs(sum - 1) > 1e-9 ? sizes.map((s) => s / sum) : [...sizes];
  const set = (node: SplitNode, depth: number): SplitNode | null => {
    if ("pane" in node) return null;
    if (depth === path.length) {
      if (next.length !== node.children.length || next.every((s, i) => s === node.sizes[i])) return null;
      return { ...node, sizes: next };
    }
    const i = path[depth]!;
    const child = node.children[i];
    const changed = child && set(child, depth + 1);
    return changed ? { ...node, children: node.children.map((c, j) => (j === i ? changed : c)) } : null;
  };
  const tree = set(layoutTree(layout), 0);
  return tree ? { ...layout, tree } : layout;
}

/** Moves a tab to another pane (used by drag and drop between tab bars). */
export function moveTab<R>(layout: Layout<R>, tabId: string, toPane: string, index?: number): Layout<R> {
  const from = paneOf(layout, tabId);
  const to = layout.panes.find((p) => p.id === toPane);
  if (!from || !to) return layout;
  const tab = findTab(layout, tabId)!;
  const insert = (p: Pane<R>): Pane<R> => {
    const tabs = p.tabs.filter((t) => t.id !== tabId);
    tabs.splice(index ?? tabs.length, 0, tab);
    return { ...p, tabs, active: tabId };
  };
  if (from === to) {
    const moved = insert(from);
    if (layout.focused === toPane && from.active === tabId && moved.tabs.every((t, i) => t === from.tabs[i])) return layout;
    return { ...layout, focused: toPane, panes: layout.panes.map((p) => (p === from ? moved : p)) };
  }
  const without = closeTab(layout, tabId, () => tab);
  return { ...without, focused: toPane, panes: without.panes.map((p) => (p.id === toPane ? insert(p) : p)) };
}

export function cycleTab<R>(layout: Layout<R>, step: 1 | -1): Layout<R> {
  const pane = focusedPane(layout);
  const idx = pane.tabs.findIndex((t) => t.id === pane.active);
  const next = pane.tabs[(idx + step + pane.tabs.length) % pane.tabs.length]!;
  return activate(layout, pane.id, next.id);
}

/** Selects the tab at `index` in the focused pane; an index past the end selects the last tab. */
export function selectIndex<R>(layout: Layout<R>, index: number): Layout<R> {
  const pane = focusedPane(layout);
  const tab = index >= pane.tabs.length ? pane.tabs[pane.tabs.length - 1] : pane.tabs[index];
  return tab ? activate(layout, pane.id, tab.id) : layout;
}

/**
 * For each tab, the shortest folder suffix that tells it apart from the other tabs with the same
 * title (`index.ts` in `ui/src` and in `server/src` → `ui/src`, `server/src`); undefined for a tab
 * whose title is unique or that has no `location` (its folder, `/`-separated).
 */
export function distinguishingFolders(items: Array<{ title: string; location?: string }>): Array<string | undefined> {
  const segs = items.map((x) => (x.location ?? "").split("/").filter(Boolean));
  return items.map((item, i) => {
    if (item.location === undefined) return undefined;
    const same = items.flatMap((other, j) => (other.title === item.title && other.location !== undefined ? [j] : []));
    const places = new Set(same.map((j) => segs[j]!.join("/")));
    if (places.size < 2) return undefined;
    const most = Math.max(...same.map((j) => segs[j]!.length));
    for (let n = 1; n <= most; n++) {
      const suffixes = new Set([...places].map((p) => p.split("/").filter(Boolean).slice(-n).join("/")));
      if (suffixes.size === places.size) return segs[i]!.slice(-n).join("/");
    }
    return segs[i]!.join("/");
  });
}

export type PaneDirection = "left" | "right" | "up" | "down";
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where each pane sits in the unit square, from the split tree. */
export function paneRects<R>(layout: Layout<R>): Map<string, Rect> {
  const out = new Map<string, Rect>();
  const walk = (node: SplitNode, r: Rect) => {
    if ("pane" in node) return void out.set(node.pane, r);
    let at = 0;
    node.children.forEach((c, i) => {
      const s = node.sizes[i]!;
      walk(c, node.dir === "row" ? { x: r.x + at * r.w, y: r.y, w: s * r.w, h: r.h } : { x: r.x, y: r.y + at * r.h, w: r.w, h: s * r.h });
      at += s;
    });
  };
  walk(layoutTree(layout), { x: 0, y: 0, w: 1, h: 1 });
  return out;
}

/** The pane next to the focused one in `dir` (the one overlapping it most along the edge); undefined when none. */
export function paneInDirection<R>(layout: Layout<R>, dir: PaneDirection): string | undefined {
  const rects = paneRects(layout);
  const from = rects.get(layout.focused);
  if (!from) return undefined;
  const eps = 1e-6;
  let best: { id: string; gap: number; overlap: number } | undefined;
  for (const [id, r] of rects) {
    if (id === layout.focused) continue;
    const horizontal = dir === "left" || dir === "right";
    const gap =
      dir === "right" ? r.x - (from.x + from.w) : dir === "left" ? from.x - (r.x + r.w) : dir === "down" ? r.y - (from.y + from.h) : from.y - (r.y + r.h);
    if (gap < -eps) continue;
    const overlap = horizontal ? Math.min(from.y + from.h, r.y + r.h) - Math.max(from.y, r.y) : Math.min(from.x + from.w, r.x + r.w) - Math.max(from.x, r.x);
    if (overlap <= eps) continue;
    if (!best || gap < best.gap - eps || (Math.abs(gap - best.gap) <= eps && overlap > best.overlap)) best = { id, gap, overlap };
  }
  return best?.id;
}

/**
 * Moves the split edge nearest the focused pane in `dir` by `step` (a share of that split): the
 * edge after the pane for right/down when there is one, else the one before it. No pane goes below
 * `min`; nothing changes without a split in that direction.
 */
export function nudgeSplit<R>(layout: Layout<R>, dir: PaneDirection, step = 0.05, min = 0.1): Layout<R> {
  const want = dir === "left" || dir === "right" ? "row" : "column";
  const trail: { path: number[]; node: Extract<SplitNode, { dir: string }>; index: number }[] = [];
  const find = (node: SplitNode, path: number[]): boolean => {
    if ("pane" in node) return node.pane === layout.focused;
    for (let i = 0; i < node.children.length; i++) {
      if (find(node.children[i]!, [...path, i])) {
        trail.push({ path, node, index: i });
        return true;
      }
    }
    return false;
  };
  if (!find(layoutTree(layout), [])) return layout;
  const hit = trail.find((x) => x.node.dir === want);
  if (!hit) return layout;
  const { node, index: i, path } = hit;
  const forward = dir === "right" || dir === "down";
  // The edge between children a and a+1 moves by +step (forward) or -step.
  const a = forward ? (i < node.children.length - 1 ? i : i - 1) : i > 0 ? i - 1 : i;
  const delta = forward ? step : -step;
  const sizes = [...node.sizes];
  const left = sizes[a]! + delta;
  const right = sizes[a + 1]! - delta;
  if (left < min - 1e-9 || right < min - 1e-9) return layout;
  sizes[a] = left;
  sizes[a + 1] = right;
  return resizeSplit(layout, path, sizes);
}
