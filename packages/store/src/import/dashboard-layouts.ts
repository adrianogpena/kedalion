// g15: settings.json layouts and presets into dashboard_layout (import.md L39, L113-124).
import type { Counts, ImportContext, ImportSource } from "./types";

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const ID = /^[\w.-]{1,64}$/;
const MAX_LAYOUTS = 20;
const MAX_ITEMS = 50;
const MAX_PRESETS = 50;
const MAX_NAME = 40;
const MAX_TITLE = 200;
const MAX_ICON = 64;

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

interface Item {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  title?: string;
  icon?: string;
  collapsed?: true;
  config?: Rec;
}

interface PreparedLayout {
  id: string;
  name: string;
  items: Item[];
}

interface PreparedPreset {
  id: string;
  name: string;
  body: Rec;
}

const ID_KEYS: [string, string][] = [
  ["environment", "environment"],
  ["environmentId", "environment"],
  ["project", "project"],
  ["projectId", "project"],
];

function seedDefaults(ctx: ImportContext, kind: string): Rec {
  const raw = ctx.seed["dashboard.panelDefaults"];
  if (!isRec(raw)) return {};
  const out: Rec = {};
  for (const [k, v] of Object.entries(raw)) if (!isRec(v)) out[k] = v;
  const own = raw[kind];
  if (isRec(own)) Object.assign(out, own);
  return out;
}

/** The cleaned config with secrets in the vault; undefined for an unknown kind. */
async function prepareConfig(ctx: ImportContext, kind: string, raw: unknown, refOf: (key: string) => string): Promise<{ config: Rec } | undefined> {
  const panel = ctx.helpers.panel(kind);
  if (!panel) return undefined;
  const source: Rec = isRec(raw) ? { ...raw } : {};
  if (kind === "spellcheck" && "server" in source) {
    const server = source.server;
    delete source.server;
    if (typeof server === "string" && server.trim()) {
      const dashboard = isRec(ctx.config.dashboard) ? ctx.config.dashboard : {};
      const spell = isRec(dashboard.spellcheck) ? dashboard.spellcheck : {};
      ctx.config.dashboard = { ...dashboard, spellcheck: { ...spell, server: server.trim() } };
    }
  }
  const secrets: Rec = {};
  for (const key of panel.secretKeys) {
    if (key in source) {
      secrets[key] = source[key];
      delete source[key];
    }
  }
  for (const [key, type] of ID_KEYS) {
    const v = source[key];
    if (typeof v === "string" && v) source[key] = ctx.ids.get(type, v) ?? v;
  }
  const config = { ...panel.clean(source) };
  for (const [key, value] of Object.entries(seedDefaults(ctx, kind))) {
    if (key in config || panel.secretKeys.includes(key)) continue;
    const probe = panel.clean({ ...config, [key]: value });
    if (key in probe) config[key] = probe[key];
  }
  for (const key of panel.secretKeys) {
    const value = secrets[key];
    if (typeof value === "string" && value !== "") {
      const ref = refOf(key);
      await ctx.vault.set(ref, value);
      config[key] = { $vault: ref };
    } else if (isRec(value) && typeof value.$vault === "string") {
      config[key] = { $vault: value.$vault };
    }
  }
  return { config };
}

async function prepareLayouts(raw: unknown, ctx: ImportContext): Promise<{ layouts: PreparedLayout[]; active: string; read: number; skipped: number }> {
  const out: PreparedLayout[] = [];
  let read = 0;
  let skipped = 0;
  if (!isRec(raw) || !Array.isArray(raw.layouts)) return { layouts: out, active: "", read, skipped };
  const seen = new Set<string>();
  for (const entry of raw.layouts.slice(0, MAX_LAYOUTS)) {
    read++;
    if (!isRec(entry) || typeof entry.id !== "string" || !ID.test(entry.id) || seen.has(entry.id)) {
      ctx.drop("settings.json:dashboardLayouts", "layout with a missing, invalid or repeated id");
      skipped++;
      continue;
    }
    seen.add(entry.id);
    const name = (typeof entry.name === "string" ? entry.name.trim() : "").slice(0, MAX_NAME) || "Dashboard";
    const items: Item[] = [];
    const ids = new Set<string>();
    for (const it of (Array.isArray(entry.items) ? entry.items : []).slice(0, MAX_ITEMS)) {
      read++;
      const path = `settings.json:dashboardLayouts.${entry.id}`;
      if (!isRec(it) || typeof it.id !== "string" || !ID.test(it.id) || ids.has(it.id)) {
        ctx.drop(path, "panel with a missing, invalid or repeated id");
        skipped++;
        continue;
      }
      const kind = typeof it.kind === "string" && it.kind ? it.kind : it.id;
      if (!isInt(it.x) || !isInt(it.y) || !isInt(it.w) || !isInt(it.h)) {
        ctx.drop(`${path}.${it.id}`, "panel position or size is not valid");
        skipped++;
        continue;
      }
      const prepared = await prepareConfig(ctx, kind, it.config, (key) => `dashboardPanels:${entry.id}:${it.id}:${key}`);
      if (!prepared) {
        ctx.drop(`${path}.${it.id}`, `unknown panel kind ${kind}`);
        skipped++;
        continue;
      }
      ids.add(it.id);
      const item: Item = { id: it.id, kind, x: it.x, y: it.y, w: it.w, h: it.h };
      if (typeof it.title === "string" && it.title && it.title.length <= MAX_TITLE) item.title = it.title;
      if (typeof it.icon === "string" && it.icon && it.icon.length <= MAX_ICON) item.icon = it.icon;
      if (it.collapsed === true) item.collapsed = true;
      if (it.config !== undefined || Object.keys(prepared.config).length) item.config = prepared.config;
      items.push(item);
    }
    out.push({ id: entry.id, name, items });
  }
  const active = typeof raw.active === "string" && seen.has(raw.active) ? raw.active : (out[0]?.id ?? "");
  return { layouts: out, active, read, skipped };
}

async function preparePresets(raw: unknown, ctx: ImportContext): Promise<{ presets: PreparedPreset[]; read: number; skipped: number }> {
  const out: PreparedPreset[] = [];
  let read = 0;
  let skipped = 0;
  if (!Array.isArray(raw)) return { presets: out, read, skipped };
  const seen = new Set<string>();
  for (const entry of raw.slice(0, MAX_PRESETS)) {
    read++;
    const name = isRec(entry) && typeof entry.name === "string" ? entry.name.trim() : "";
    if (!isRec(entry) || typeof entry.id !== "string" || !ID.test(entry.id) || seen.has(entry.id) || !name || name.length > MAX_NAME || typeof entry.kind !== "string") {
      ctx.drop("settings.json:dashboardPresets", "preset with a missing or invalid field");
      skipped++;
      continue;
    }
    if (!isInt(entry.w) || !isInt(entry.h)) {
      ctx.drop(`settings.json:dashboardPresets.${entry.id}`, "preset size is not valid");
      skipped++;
      continue;
    }
    const prepared = await prepareConfig(ctx, entry.kind, entry.config, (key) => `dashboardPresets:${entry.id}:${key}`);
    if (!prepared) {
      ctx.drop(`settings.json:dashboardPresets.${entry.id}`, `unknown panel kind ${entry.kind}`);
      skipped++;
      continue;
    }
    seen.add(entry.id);
    const body: Rec = { kind: entry.kind, w: entry.w, h: entry.h };
    if (entry.config !== undefined) body.config = prepared.config;
    if (typeof entry.title === "string" && entry.title && entry.title.length <= MAX_TITLE) body.title = entry.title;
    if (typeof entry.icon === "string" && entry.icon && entry.icon.length <= MAX_ICON) body.icon = entry.icon;
    out.push({ id: entry.id, name, body });
  }
  return { presets: out, read, skipped };
}

const UPSERT =
  "INSERT INTO dashboard_layout (id, kind, name, position, active, body) VALUES (?, ?, ?, ?, ?, ?) " +
  "ON CONFLICT(id, kind) DO UPDATE SET name = excluded.name, position = excluded.position, active = excluded.active, body = excluded.body";

// The Dashboard's ledger of panel secrets (dashboard/src/layouts/store.ts): the vault cannot list its keys, so a ref missing here is never removed.
const SECRET_REFS_KEY = "kedalion.dashboard.secretRefs";

function rememberRefs(ctx: ImportContext, bodies: string): void {
  const found = [...bodies.matchAll(/"\$vault":"(dashboard(?:Panels|Presets):[^"]+)"/g)].map((m) => m[1]!);
  if (!found.length) return;
  const row = ctx.db.get<{ value: string }>("SELECT value FROM ui_state WHERE key = ?", [SECRET_REFS_KEY]);
  let known: string[] = [];
  try {
    const refs = (JSON.parse(row?.value ?? "{}") as { refs?: unknown }).refs;
    if (Array.isArray(refs)) known = refs.filter((r): r is string => typeof r === "string");
  } catch {
    // an unreadable ledger is rewritten
  }
  ctx.db.run("INSERT INTO ui_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [
    SECRET_REFS_KEY,
    JSON.stringify({ refs: [...new Set([...known, ...found])] }),
  ]);
}

export function layoutsSource(): ImportSource {
  return {
    id: "settings.json#layouts",
    file: "settings.json",
    config: true,
    async prepare(json, ctx): Promise<() => Counts> {
      const settings = isRec(json) ? json : {};
      const l = await prepareLayouts(settings.dashboardLayouts, ctx);
      const p = await preparePresets(settings.dashboardPresets, ctx);
      return () => {
        let written = 0;
        if (l.layouts.length) ctx.db.run("UPDATE dashboard_layout SET active = 0 WHERE kind = 'layout'");
        l.layouts.forEach((layout, position) => {
          ctx.db.run(UPSERT, [layout.id, "layout", layout.name, position, layout.id === l.active ? 1 : 0, JSON.stringify(layout.items)]);
          written++;
        });
        p.presets.forEach((preset, position) => {
          ctx.db.run(UPSERT, [preset.id, "preset", preset.name, position, 0, JSON.stringify(preset.body)]);
          written++;
        });
        rememberRefs(ctx, JSON.stringify([l.layouts, p.presets]));
        return { read: l.read + p.read, written, skipped: l.skipped + p.skipped };
      };
    },
  };
}
