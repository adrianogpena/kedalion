// g16: agents/*.json, agents/trash, browser/*.json.
// Spec: import.md L58-70 (agents and browser rows of Sources), L72 (nothing from app-profile).
import { join } from "node:path";
import type { Db } from "@kedalion/core/ports";
import { readJson, writeJson } from "@kedalion/platform/json-file";
import { copyTrashEntry, isSafeTrashId } from "./agents-trash";
import type { Counts, ImportContext, ImportSource } from "./types";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => {
  const out: string[] = [];
  if (Array.isArray(v)) for (const x of v) if (typeof x === "string" && x && !out.includes(x)) out.push(x);
  return out;
};
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const slash = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const projectKeyOf = (node: string) => node.split("\u0000")[0] ?? node;
const UNSAFE_KEY = new Set(["__proto__", "constructor", "prototype"]);

function setUiState(db: Db, key: string, value: unknown): number {
  return db.run(
    "insert into ui_state (key, value) values (?, ?) on conflict(key) do update set value = excluded.value where value is not excluded.value",
    [key, JSON.stringify(value)],
  ).changes;
}

function upsertUser(db: Db, id: string, cols: Obj): number {
  const names = Object.keys(cols);
  if (!names.length) return 0;
  const sets = names.map((n) => `${n} = excluded.${n}`).join(", ");
  const diff = names.map((n) => `session_user.${n} is not excluded.${n}`).join(" or ");
  const sql = `insert into session_user (session_id, ${names.join(", ")}) values (?, ${names.map(() => "?").join(", ")}) on conflict(session_id) do update set ${sets} where ${diff}`;
  return db.run(sql, [id, ...Object.values(cols)]).changes;
}

/** `{projects, hidden}` or a bare project list. */
function projectsSource(): ImportSource {
  return {
    id: "agents/projects.json",
    file: "agents/projects.json",
    prepare: (json, ctx) => () => projectsWriter(json, ctx.db),
  };
}

function projectsWriter(json: unknown, db: Db): Counts {
  const list = Array.isArray(json) ? json : isObj(json) ? json.projects : undefined;
  const hidden = new Set(isObj(json) ? strings(json.hidden).map(slash) : []);
  let read = 0;
  let written = 0;
  const seen = new Set<string>();
  for (const p of Array.isArray(list) ? list : []) {
    read++;
    const path = isObj(p) && typeof p.path === "string" ? p.path.trim() : "";
    const key = slash(path);
    if (!path || seen.has(key)) continue;
    seen.add(key);
    written += db.run(
      `insert into agents_project (path, position, hidden) values (?, ?, ?)
       on conflict(path) do update set position = excluded.position, hidden = excluded.hidden
       where position is not excluded.position or hidden is not excluded.hidden`,
      [key, seen.size - 1, hidden.has(key) ? 1 : 0],
    ).changes;
  }
  return { read, written, skipped: read - seen.size };
}

function treeParts(raw: unknown) {
  const o = isObj(raw) ? raw : {};
  const folders: { id: string; name: string; projects: string[] }[] = [];
  const inFolder = new Set<string>();
  const ids = new Set<string>();
  if (Array.isArray(o.folders)) {
    for (const f of o.folders) {
      if (!isObj(f) || typeof f.id !== "string" || !f.id || typeof f.name !== "string" || !f.name.trim() || ids.has(f.id)) continue;
      ids.add(f.id);
      const projects = strings(f.projects).map(projectKeyOf).filter((k) => !inFolder.has(k));
      for (const k of projects) inFolder.add(k);
      folders.push({ id: f.id, name: f.name.replace(/\s+/g, " ").trim().slice(0, 80), projects });
    }
  }
  const topOrder = strings(o.topOrder).map(projectKeyOf).filter((k) => !inFolder.has(k));
  const sessionOrder: Record<string, string[]> = {};
  if (isObj(o.sessionOrder)) {
    for (const [k, v] of Object.entries(o.sessionOrder)) {
      const ids2 = strings(v);
      const key = projectKeyOf(k);
      if (ids2.length && !UNSAFE_KEY.has(key)) sessionOrder[key] = [...new Set([...(sessionOrder[key] ?? []), ...ids2])];
    }
  }
  const sort = o.sort === "recent" || o.sort === "actionable" ? o.sort : "manual";
  const view = o.view === "active" ? "active" : "normal";
  return { folders, topOrder, sessionOrder, collapsed: strings(o.collapsed), sort, view };
}

function treeSource(): ImportSource {
  return {
    id: "agents/tree.json",
    file: "agents/tree.json",
    prepare(json, ctx) {
      const t = treeParts(json);
      return () => {
        const db = ctx.db;
        let read = 0;
        let written = 0;
        const item = (kind: string, key: string, folder: string | null, parent: string | null, position: number) => {
          read++;
          written += db.run(
            `insert into folder_item (kind, key, folder_id, parent, position) values (?, ?, ?, ?, ?)
             on conflict(kind, key) do update set folder_id = excluded.folder_id, parent = excluded.parent, position = excluded.position
             where folder_id is not excluded.folder_id or parent is not excluded.parent or position is not excluded.position`,
            [kind, key, folder, parent, position],
          ).changes;
        };
        t.folders.forEach((f, i) => {
          read++;
          written += db.run(
            `insert into folder (id, name, position) values (?, ?, ?)
             on conflict(id) do update set name = excluded.name, position = excluded.position
             where name is not excluded.name or position is not excluded.position`,
            [f.id, f.name, i],
          ).changes;
          f.projects.forEach((k, p) => item("project", k, f.id, null, p));
        });
        t.topOrder.forEach((k, p) => item("project", k, null, null, p));
        const placed = new Set<string>();
        for (const [project, ids] of Object.entries(t.sessionOrder)) {
          let pos = 0;
          for (const id of ids) {
            if (placed.has(id)) continue;
            placed.add(id);
            item("session", id, null, project, pos++);
          }
        }
        read++;
        written += setUiState(db, "kedalion.agents.tree", { collapsed: t.collapsed, sort: t.sort, view: t.view });
        return { read, written, skipped: read - written };
      };
    },
  };
}

function seenSource(): ImportSource {
  return {
    id: "agents/seen.json",
    file: "agents/seen.json",
    prepare(json, ctx) {
      const map = isObj(json) ? json : {};
      return () => {
        let read = 0;
        let written = 0;
        for (const [id, stamp] of Object.entries(map)) {
          read++;
          if (!isSafeTrashId(id) || !finite(stamp)) continue;
          written += upsertUser(ctx.db, id, { seen: Math.round(stamp) });
        }
        return { read, written, skipped: read - written };
      };
    },
  };
}

function sessionStateSource(): ImportSource {
  return {
    id: "agents/session-state.json",
    file: "agents/session-state.json",
    prepare(json, ctx) {
      const map = isObj(json) ? json : {};
      return () => {
        let read = 0;
        let written = 0;
        for (const [id, v] of Object.entries(map)) {
          read++;
          if (!isSafeTrashId(id) || !isObj(v)) continue;
          const cols: Obj = {};
          const pin = v.pin === "top" || v.pin === "bottom" ? v.pin : v.pin === undefined && v.pinned === true ? "top" : undefined;
          if (pin) cols.pinned = pin;
          if (typeof v.name === "string" && v.name.trim()) cols.name = v.name.trim().slice(0, 200);
          if (typeof v.archived === "boolean") cols.archived = v.archived ? 1 : 0;
          written += upsertUser(ctx.db, id, cols);
        }
        return { read, written, skipped: read - written };
      };
    },
  };
}

const SECTION_IDS = new Set(["sessions", "usage"]);

function uiStateSource(): ImportSource {
  return {
    id: "agents/ui-state.json",
    file: "agents/ui-state.json",
    prepare(json, ctx) {
      const values = isObj(json) && isObj(json.values) ? json.values : {};
      const next: Record<string, Obj> = {};
      const active = values["kedalion.agents.activeProject"];
      if (isObj(active) && typeof active.path === "string" && active.path) next["kedalion.agents.activeProject"] = { path: active.path };
      const sections = values["kedalion.agents.sections"];
      if (isObj(sections)) {
        const ids = (v: unknown) => strings(v).filter((x) => SECTION_IDS.has(x));
        next["kedalion.agents.sections"] = {
          ...(sections.order === undefined ? {} : { order: ids(sections.order) }),
          collapsed: ids(sections.collapsed),
          hidden: ids(sections.hidden),
        };
      }
      const widths = values["kedalion.agents.widths"];
      if (isObj(widths) && widths.sidebar !== undefined) {
        const w = widths.sidebar;
        if (finite(w) && w >= 220 && w <= 520) next["kedalion.agents.widths"] = { sidebar: Math.round(w) };
        else ctx.drop("agents/ui-state.json:kedalion.agents.widths", "sidebar width out of range");
      }
      return () => {
        let written = 0;
        for (const [key, value] of Object.entries(next)) written += setUiState(ctx.db, key, value);
        const read = Object.keys(values).length;
        return { read, written, skipped: Math.max(0, read - written) };
      };
    },
  };
}

interface TrashRow {
  id: string;
  account: string;
  title: string;
  originalPath: string;
  trashedAt: number;
}

function trashSource(): ImportSource {
  return {
    id: "agents/trash/manifest.json",
    file: "agents/trash/manifest.json",
    async prepare(json, ctx) {
      const rows: TrashRow[] = [];
      let bad = 0;
      for (const e of Array.isArray(json) ? json : []) {
        if (!isObj(e) || !isSafeTrashId(e.id) || typeof e.originalPath !== "string" || !e.originalPath || !finite(e.trashedAt)) {
          bad++;
          continue;
        }
        rows.push({
          id: e.id,
          account: typeof e.agent === "string" && e.agent ? e.agent : "claude",
          title: typeof e.title === "string" ? e.title : "",
          originalPath: e.originalPath,
          trashedAt: Math.round(e.trashedAt),
        });
      }
      const fromDir = join(ctx.from, "agents", "trash");
      const toDir = join(ctx.home, "agents-trash");
      for (const r of rows) {
        try {
          await copyTrashEntry(fromDir, toDir, r.id);
        } catch (err) {
          ctx.drop(`agents/trash/${r.id}`, `could not copy: ${(err as Error).message}`);
        }
      }
      return () => {
        let written = 0;
        for (const r of rows) {
          written += ctx.db.run(
            `insert into trash (id, account, title, original_path, trashed_at) values (?, ?, ?, ?, ?)
             on conflict(id) do update set account = excluded.account, title = excluded.title, original_path = excluded.original_path, trashed_at = excluded.trashed_at
             where account is not excluded.account or title is not excluded.title or original_path is not excluded.original_path or trashed_at is not excluded.trashed_at`,
            [r.id, r.account, r.title, r.originalPath, r.trashedAt],
          ).changes;
        }
        const read = rows.length + bad;
        return { read, written, skipped: read - written };
      };
    },
  };
}

function limitOf(v: unknown): { daily?: number; monthly?: number } {
  if (!isObj(v)) return {};
  const out: { daily?: number; monthly?: number } = {};
  for (const k of ["daily", "monthly"] as const) {
    const n = v[k];
    if (finite(n) && n > 0 && n <= 1e9) out[k] = n;
  }
  return out;
}

function budgetsSource(): ImportSource {
  return {
    id: "agents/budgets.json",
    file: "agents/budgets.json",
    prepare(json, ctx) {
      const o = isObj(json) ? json : {};
      const scopes: { project: string | null; limits: { daily?: number; monthly?: number } }[] = [{ project: null, limits: limitOf(o.global) }];
      if (isObj(o.projects)) {
        for (const [k, v] of Object.entries(o.projects)) if (k) scopes.push({ project: slash(k), limits: limitOf(v) });
      }
      return () => {
        const db = ctx.db;
        let read = 0;
        let written = 0;
        for (const s of scopes) {
          for (const [field, period] of [["monthly", "month"], ["daily", "day"]] as const) {
            const amount = s.limits[field];
            if (amount === undefined) continue;
            read++;
            const found = db.get<{ id: string; amount: number }>(
              "select id, amount from budget where account = '' and coalesce(project, '') = ? and period = ?",
              [s.project ?? "", period],
            );
            if (found) {
              if (found.amount !== amount) written += db.run("update budget set amount = ? where id = ?", [amount, found.id]).changes;
              continue;
            }
            let id = ctx.newId().slice(0, 8);
            while (db.get("select 1 from budget where id = ?", [id])) id = ctx.newId().slice(0, 8);
            written += db.run(
              "insert into budget (id, account, project, amount, currency, period, reset_day, warn_at, crit_at) values (?, '', ?, ?, 'USD', ?, 1, 80, 100)",
              [id, s.project, amount, period],
            ).changes;
          }
        }
        return { read, written, skipped: read - written };
      };
    },
  };
}

type StatuslineEntry = { previous: Obj | null; command: string };

function statuslineSource(): ImportSource {
  return {
    id: "agents/statusline.json",
    file: "agents/statusline.json",
    async prepare(json, ctx: ImportContext) {
      const incoming: Record<string, StatuslineEntry> = {};
      let bad = 0;
      for (const [account, e] of Object.entries(isObj(json) ? json : {})) {
        if (UNSAFE_KEY.has(account) || !isObj(e) || typeof e.command !== "string" || (e.previous !== null && e.previous !== undefined && !isObj(e.previous))) {
          bad++;
          continue;
        }
        incoming[account] = { previous: isObj(e.previous) ? e.previous : null, command: e.command };
      }
      const file = join(ctx.home, "statusline", "state.json");
      const current = (await readJson<Obj>(file, isObj)) ?? {};
      const added = Object.keys(incoming).filter((a) => !(a in current));
      if (added.length) {
        const next: Obj = { ...current };
        for (const a of added) next[a] = incoming[a];
        await writeJson(file, next);
      }
      return () => {
        const read = Object.keys(incoming).length + bad;
        return { read, written: added.length, skipped: read - added.length };
      };
    },
  };
}

function favoritesSource(): ImportSource {
  return {
    id: "browser/favorites.json",
    file: "browser/favorites.json",
    prepare(json, ctx) {
      const list = Array.isArray(json) ? json : [];
      return () => {
        const db = ctx.db;
        const urls = list.filter((u): u is string => typeof u === "string" && u.trim() !== "").slice(0, 500);
        let written = 0;
        for (const url of urls) {
          if (db.get("select 1 from browser_favorite where url = ?", [url])) continue;
          const next = (db.get<{ n: number | null }>("select max(position) as n from browser_favorite")?.n ?? -1) + 1;
          written += db.run("insert into browser_favorite (position, url) values (?, ?)", [next, url]).changes;
        }
        return { read: list.length, written, skipped: list.length - written };
      };
    },
  };
}

function targetsSource(): ImportSource {
  return {
    id: "browser/targets.json",
    file: "browser/targets.json",
    prepare(json, ctx) {
      const rows: { origin: string; name: string; text: string | null; selector: string | null; label: string | null }[] = [];
      let bad = 0;
      for (const [origin, names] of Object.entries(isObj(json) ? json : {})) {
        if (!isObj(names)) {
          bad++;
          continue;
        }
        for (const [name, t] of Object.entries(names)) {
          const text = isObj(t) && typeof t.text === "string" ? t.text : null;
          const selector = isObj(t) && typeof t.selector === "string" ? t.selector : null;
          const label = isObj(t) && typeof t.label === "string" ? t.label : null;
          if (text === null && selector === null && label === null) bad++;
          else rows.push({ origin, name, text, selector, label });
        }
      }
      return () => {
        let written = 0;
        for (const r of rows) {
          written += ctx.db.run(
            `insert into browser_target (origin, name, text, selector, label) values (?, ?, ?, ?, ?)
             on conflict(origin, name) do update set text = excluded.text, selector = excluded.selector, label = excluded.label
             where text is not excluded.text or selector is not excluded.selector or label is not excluded.label`,
            [r.origin, r.name, r.text, r.selector, r.label],
          ).changes;
        }
        const read = rows.length + bad;
        return { read, written, skipped: read - written };
      };
    },
  };
}

export function agentsBrowserSources(): ImportSource[] {
  return [
    projectsSource(),
    treeSource(),
    seenSource(),
    sessionStateSource(),
    uiStateSource(),
    trashSource(),
    budgetsSource(),
    statuslineSource(),
    favoritesSource(),
    targetsSource(),
  ];
}
