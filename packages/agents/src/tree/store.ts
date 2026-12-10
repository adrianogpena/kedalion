import type { Db } from "@kedalion/core";
import type { AgentsTree, AgentStatus } from "../types";
import { applyOp, arrangeTop, emptyState, normalizeState, orderSessions, projectKeyOf, replaceClearedId as replaceCleared, strings, type TreeState } from "./model";

export const TREE_UI_KEY = "kedalion.agents.tree";

export interface TreeSession {
  id: string;
  project: string;
  account: string;
  updatedAt: number;
  pinned: "top" | "bottom" | null;
  status: AgentStatus;
}

export type TreeOp = { op: string; [k: string]: unknown };

export interface TreeStore {
  get(sessions: readonly TreeSession[]): AgentsTree;
  patch(op: TreeOp, sessions: readonly TreeSession[]): { ok: boolean; error?: "invalid" | "noop" | "activeView"; tree: AgentsTree };
  replaceClearedId(project: string, oldId: string, newId: string): void;
}

interface UiStateLike {
  get(key: string): unknown;
  put(key: string, value: object): void;
}

interface ItemRow {
  kind: string;
  key: string;
  folder_id: string | null;
  parent: string | null;
}

function readUi(uiState: UiStateLike): Pick<TreeState, "collapsed" | "sort" | "view"> {
  let raw = uiState.get(TREE_UI_KEY) as unknown;
  if (raw && typeof raw === "object" && "value" in raw) raw = (raw as { value: unknown }).value;
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    collapsed: strings(o.collapsed),
    sort: o.sort === "recent" || o.sort === "actionable" ? o.sort : "manual",
    view: o.view === "active" ? "active" : "normal",
  };
}

export function createTreeStore(deps: { db: Db; uiState: UiStateLike }): TreeStore {
  const { db, uiState } = deps;

  function load(): TreeState {
    const state: TreeState = { ...emptyState(), ...readUi(uiState) };
    state.folders = db.all<{ id: string; name: string }>("SELECT id, name FROM folder ORDER BY position, id").map((f) => ({ id: f.id, name: f.name, projects: [] }));
    const byId = new Map(state.folders.map((f) => [f.id, f]));
    const rows = db.all<ItemRow>("SELECT kind, key, folder_id, parent FROM folder_item ORDER BY position, key");
    for (const r of rows) {
      if (r.kind === "project") {
        const f = r.folder_id ? byId.get(r.folder_id) : undefined;
        if (f) f.projects.push(r.key);
        else if (!r.folder_id) state.topOrder.push(r.key);
      } else if (r.kind === "session" && r.parent) {
        (state.sessionOrder[r.parent] ??= []).push(r.key);
      }
    }
    return normalizeState(state);
  }

  const ordersOf = (s: TreeState) => JSON.stringify([s.folders, s.topOrder, s.sessionOrder]);
  const uiOf = (s: TreeState) => JSON.stringify([s.collapsed, s.sort, s.view]);

  function save(before: TreeState, after: TreeState): void {
    if (ordersOf(before) !== ordersOf(after)) {
      db.transaction(() => {
        db.run("DELETE FROM folder");
        db.run("DELETE FROM folder_item");
        after.folders.forEach((f, i) => {
          db.run("INSERT INTO folder (id, name, position) VALUES (?, ?, ?)", [f.id, f.name, i]);
          f.projects.forEach((k, j) => db.run("INSERT INTO folder_item (kind, key, folder_id, parent, position) VALUES ('project', ?, ?, NULL, ?)", [k, f.id, j]));
        });
        after.topOrder.forEach((k, j) => db.run("INSERT OR REPLACE INTO folder_item (kind, key, folder_id, parent, position) VALUES ('project', ?, NULL, NULL, ?)", [k, j]));
        for (const [project, ids] of Object.entries(after.sessionOrder)) {
          ids.forEach((id, j) => db.run("INSERT OR REPLACE INTO folder_item (kind, key, folder_id, parent, position) VALUES ('session', ?, NULL, ?, ?)", [id, project, j]));
        }
      });
    }
    if (uiOf(before) !== uiOf(after)) uiState.put(TREE_UI_KEY, { collapsed: after.collapsed, sort: after.sort, view: after.view });
  }

  function view(state: TreeState, sessions: readonly TreeSession[]): AgentsTree {
    const byProject = new Map<string, TreeSession[]>();
    for (const s of sessions) {
      const k = projectKeyOf(s.project);
      const list = byProject.get(k);
      if (list) list.push(s);
      else byProject.set(k, [s]);
    }
    const sessionOrder: Record<string, string[]> = {};
    for (const [k, ids] of Object.entries(state.sessionOrder)) if (ids.length) sessionOrder[k] = [...ids];
    for (const [k, list] of byProject) {
      sessionOrder[k] = orderSessions(list, state.sort, state.sessionOrder[k] ?? []).map((s) => s.id).filter(Boolean);
    }
    return {
      folders: state.folders.map((f) => ({ id: f.id, name: f.name, items: [...f.projects] })),
      topOrder: arrangeTop(state, [...byProject.keys()]),
      sessionOrder,
      collapsed: Object.fromEntries(state.collapsed.map((k) => [k, true])),
      sort: state.sort,
      view: state.view,
    };
  }

  return {
    get: (sessions) => view(load(), sessions),
    patch(op, sessions) {
      const before = load();
      const projectOf = new Map(sessions.filter((s) => s.id).map((s) => [s.id, projectKeyOf(s.project)]));
      const r = applyOp(before, op, { projectOfSession: (id) => projectOf.get(id) });
      if (!r.ok) return { ok: false, error: r.error, tree: view(before, sessions) };
      const after = normalizeState(r.state);
      save(before, after);
      return { ok: true, tree: view(after, sessions) };
    },
    replaceClearedId(project, oldId, newId) {
      const before = load();
      const after = replaceCleared(before, projectKeyOf(project), oldId, newId);
      if (after !== before) save(before, after);
    },
  };
}
