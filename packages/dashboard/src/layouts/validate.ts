import { dashboardInvalid } from "../base/errors";
import type { LayoutItem, LayoutState, PanelConfig, PanelKind, Preset } from "../types";

export const MAX_LAYOUTS = 20;
export const MAX_ITEMS = 50;
export const MAX_PRESETS = 50;
export const MAX_NAME = 40;
export const GRID_COLUMNS = 12;
export const MAX_ROWS = 400;
export const DEFAULT_LAYOUT_NAME = "Dashboard";
const MAX_TITLE = 200;
const MAX_ICON = 64;
const ID = /^[\w.-]{1,64}$/;
export const VAULT_REF = /^[\w.:-]{1,200}$/;

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const validId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

export const panelRef = (layoutId: string, itemId: string, key: string): string => `dashboardPanels:${layoutId}:${itemId}:${key}`;
export const presetRef = (presetId: string, key: string): string => `dashboardPresets:${presetId}:${key}`;

const fail = (path: string, message: string): never => {
  throw dashboardInvalid(`${path}: ${message}`);
};

/** Checks a config against the kind's secret fields; a plain string there is refused. */
function checkConfig(path: string, kind: PanelKind, raw: unknown): PanelConfig {
  if (!isRecord(raw)) return fail(path, "must be an object.");
  for (const f of kind.fields) {
    if (!f.secret) continue;
    const v = raw[f.key];
    if (v === undefined || v === "") continue;
    if (typeof v === "string") fail(`${path}.${f.key}`, "a secret cannot be stored in the layout.");
    if (!isRecord(v) || typeof v.$vault !== "string" || !VAULT_REF.test(v.$vault)) fail(`${path}.${f.key}`, "must be empty or a vault reference.");
  }
  return { ...raw };
}

function checkSize(path: string, kind: PanelKind, x: unknown, y: unknown, w: unknown, h: unknown, free = false): { x: number; y: number; w: number; h: number } {
  if (!isInt(w) || w < 1 || w > GRID_COLUMNS) fail(`${path}.w`, `must be a whole number from 1 to ${GRID_COLUMNS}.`);
  if (!isInt(h) || h < 1 || h > MAX_ROWS) fail(`${path}.h`, `must be a whole number from 1 to ${MAX_ROWS}.`);
  if (!free) {
    if (!isInt(x) || x < 0) fail(`${path}.x`, "must be a whole number, 0 or more.");
    if (!isInt(y) || y < 0) fail(`${path}.y`, "must be a whole number, 0 or more.");
    if ((x as number) + (w as number) > GRID_COLUMNS) fail(`${path}.x`, `the panel must fit in ${GRID_COLUMNS} columns.`);
    if ((w as number) < kind.size.minW) fail(`${path}.w`, `must be at least ${kind.size.minW}.`);
    if ((h as number) < Math.max(2, kind.size.minH)) fail(`${path}.h`, `must be at least ${Math.max(2, kind.size.minH)}.`);
  }
  return { x: (x as number) ?? 0, y: (y as number) ?? 0, w: w as number, h: h as number };
}

function checkItem(path: string, raw: unknown, kinds: ReadonlyMap<string, PanelKind>): LayoutItem {
  if (!isRecord(raw)) return fail(path, "must be an object.");
  if (!validId(raw.id)) fail(`${path}.id`, "must be 1-64 letters, digits, dots, dashes or underscores.");
  const kind = typeof raw.kind === "string" ? kinds.get(raw.kind) : undefined;
  if (!kind) return fail(`${path}.kind`, "is not a known panel kind.");
  const { x, y, w, h } = checkSize(path, kind, raw.x, raw.y, raw.w, raw.h);
  const item: LayoutItem = { id: raw.id as string, kind: kind.id, x, y, w, h };
  if (raw.title !== undefined) {
    if (typeof raw.title !== "string" || raw.title.length > MAX_TITLE) fail(`${path}.title`, `must be text of at most ${MAX_TITLE} characters.`);
    if (raw.title !== "") item.title = raw.title as string;
  }
  if (raw.icon !== undefined) {
    if (typeof raw.icon !== "string" || raw.icon.length > MAX_ICON) fail(`${path}.icon`, `must be text of at most ${MAX_ICON} characters.`);
    if (raw.icon !== "") item.icon = raw.icon as string;
  }
  if (raw.collapsed !== undefined) {
    if (typeof raw.collapsed !== "boolean") fail(`${path}.collapsed`, "must be true or false.");
    if (raw.collapsed) item.collapsed = true;
  }
  if (raw.config !== undefined) item.config = checkConfig(`${path}.config`, kind, raw.config);
  return item;
}

/** The state as stored, or a rejection with `<path>: <message>`. `active` naming no layout becomes the first one. */
export function validateState(raw: unknown, kinds: readonly PanelKind[]): LayoutState {
  const byId = new Map(kinds.map((k) => [k.id, k]));
  if (!isRecord(raw)) return fail("state", "must be an object.");
  const list = raw.layouts;
  if (!Array.isArray(list)) return fail("layouts", "must be a list.");
  if (list.length < 1 || list.length > MAX_LAYOUTS) fail("layouts", `must hold 1 to ${MAX_LAYOUTS} layouts.`);
  const seen = new Set<string>();
  const layouts: LayoutState["layouts"] = [];
  list.forEach((entry: unknown, n) => {
    const path = `layouts[${n}]`;
    if (!isRecord(entry)) return fail(path, "must be an object.");
    if (!validId(entry.id)) fail(`${path}.id`, "must be 1-64 letters, digits, dots, dashes or underscores.");
    if (seen.has(entry.id as string)) fail(`${path}.id`, "is used twice.");
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (name.length < 1 || name.length > MAX_NAME) fail(`${path}.name`, `must be 1 to ${MAX_NAME} characters.`);
    if (!Array.isArray(entry.items)) return fail(`${path}.items`, "must be a list.");
    if (entry.items.length > MAX_ITEMS) fail(`${path}.items`, `must hold at most ${MAX_ITEMS} panels.`);
    const ids = new Set<string>();
    const items = entry.items.map((it: unknown, m: number) => {
      const item = checkItem(`${path}.items[${m}]`, it, byId);
      if (ids.has(item.id)) fail(`${path}.items[${m}].id`, "is used twice.");
      ids.add(item.id);
      return item;
    });
    seen.add(entry.id as string);
    layouts.push({ id: entry.id as string, name, items });
  });
  const active = typeof raw.active === "string" && seen.has(raw.active) ? raw.active : layouts[0]!.id;
  return { active, layouts };
}

/** One preset, or undefined when it is not valid. */
export function checkPreset(raw: unknown, kinds: ReadonlyMap<string, PanelKind>): Preset | undefined {
  try {
    if (!isRecord(raw) || !validId(raw.id)) return undefined;
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (name.length < 1 || name.length > MAX_NAME) return undefined;
    const kind = typeof raw.kind === "string" ? kinds.get(raw.kind) : undefined;
    if (!kind) return undefined;
    const { w, h } = checkSize("preset", kind, 0, 0, raw.w, raw.h, true);
    const out: Preset = { id: raw.id as string, name, kind: kind.id, w, h };
    if (raw.config !== undefined) out.config = checkConfig("preset.config", kind, raw.config);
    if (typeof raw.title === "string" && raw.title !== "" && raw.title.length <= MAX_TITLE) out.title = raw.title;
    else if (raw.title !== undefined && raw.title !== "") return undefined;
    if (typeof raw.icon === "string" && raw.icon !== "" && raw.icon.length <= MAX_ICON) out.icon = raw.icon;
    else if (raw.icon !== undefined && raw.icon !== "") return undefined;
    return out;
  } catch {
    return undefined;
  }
}
