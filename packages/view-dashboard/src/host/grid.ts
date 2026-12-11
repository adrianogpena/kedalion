import type { LayoutItem } from "../types";

export const COLS = 12;
export const MAX_LAYOUTS = 20;
export const MAX_ITEMS = 50;
export const MAX_PRESETS = 50;
export const UNDO_MAX = 20;
export const COLLAPSED_ROWS = 2;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Mins {
  minW: number;
  minH: number;
}

export const collides = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const effH = (i: Pick<LayoutItem, "h" | "collapsed">): number => (i.collapsed ? COLLAPSED_ROWS : i.h);

const boxOf = (i: LayoutItem): Box => ({ x: i.x, y: i.y, w: i.w, h: effH(i) });

/**
 * Settled positions of every item. At 12 columns: vertical compaction, the fixed item (being dragged) keeps its row;
 * at fewer columns widths are clamped and items flow in (y, x) order. Collapsed panels count as 2 rows.
 */
export function place(items: readonly LayoutItem[], cols: number, fixedId?: string): Record<string, Box> {
  const out: Record<string, Box> = {};
  const placed: Box[] = [];
  const eff = items.map((i) => {
    const w = Math.min(i.w, cols);
    return { id: i.id, x: Math.min(Math.max(0, i.x), Math.max(0, cols - w)), y: Math.max(0, i.y), w, h: effH(i) };
  });
  const order = [...eff];
  if (cols < COLS) order.sort((a, b) => a.y - b.y || a.x - b.x);
  else order.sort((a, b) => (a.id === fixedId ? -1 : b.id === fixedId ? 1 : 0) || a.y - b.y || a.x - b.x);
  for (const it of order) {
    const c: Box = { x: it.x, y: it.id === fixedId && cols >= COLS ? it.y : 0, w: it.w, h: it.h };
    if (cols < COLS) {
      let found = false;
      for (c.y = 0; !found; c.y++) {
        for (c.x = 0; c.x + c.w <= cols; c.x++) {
          if (!placed.some((p) => collides(c, p))) {
            found = true;
            break;
          }
        }
        if (found) break;
      }
    } else {
      while (placed.some((p) => collides(c, p))) c.y++;
    }
    placed.push(c);
    out[it.id] = c;
  }
  return out;
}

/** First free spot (row by row, left to right) for a `w` by `h` panel. */
export function firstFree(items: readonly LayoutItem[], w: number, h: number, cols = COLS): { x: number; y: number } {
  const width = Math.min(w, cols);
  const boxes = items.map(boxOf);
  const c: Box = { x: 0, y: 0, w: width, h };
  for (c.y = 0; ; c.y++) {
    for (c.x = 0; c.x + width <= cols; c.x++) {
      if (!boxes.some((b) => collides(c, b))) return { x: c.x, y: c.y };
    }
  }
}

export interface PackSpec {
  kind: string;
  w: number;
  h: number;
  config?: Record<string, unknown>;
}

/** Lays specs out one after the other on first free spots; ids `<kind>-<n>`. */
export function pack(specs: readonly PackSpec[]): LayoutItem[] {
  const items: LayoutItem[] = [];
  for (const s of specs) {
    const it: LayoutItem = { id: nextId(items, s.kind), kind: s.kind, x: 0, y: 0, w: Math.min(s.w, COLS), h: s.h };
    if (s.config) it.config = s.config;
    Object.assign(it, firstFree(items, it.w, it.h));
    items.push(it);
  }
  return items;
}

export function nextId(items: readonly { id: string }[], kind: string): string {
  let n = 1;
  while (items.some((i) => i.id === `${kind}-${n}`)) n++;
  return `${kind}-${n}`;
}

export function nextLayoutId(layouts: readonly { id: string }[], prefix = "layout"): string {
  let n = layouts.length + 1;
  while (layouts.some((l) => l.id === `${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}

/** Moves `from` by whole cells, kept inside the 12 columns. */
export function moveBox(from: Box, dx: number, dy: number): Box {
  return { ...from, x: Math.max(0, Math.min(COLS - from.w, from.x + dx)), y: Math.max(0, from.y + dy) };
}

/** Resizes `from` by whole cells; never below the kind's minimum (and 2 rows), never past column 12. */
export function resizeBox(from: Box, dw: number, dh: number, mins: Mins): Box {
  return {
    ...from,
    w: Math.max(Math.max(1, mins.minW), Math.min(COLS - from.x, from.w + dw)),
    h: Math.max(Math.max(COLLAPSED_ROWS, mins.minH), from.h + dh),
  };
}
