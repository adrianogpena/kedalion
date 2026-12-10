import type { AgentStatus, AgentsTree } from "../types";

/** Stored tree state: folder members and orders (rows of `folder_item`) plus the sidebar state kept in core `ui_state`. */
export interface TreeState {
  folders: { id: string; name: string; projects: string[] }[];
  topOrder: string[];
  sessionOrder: Record<string, string[]>;
  collapsed: string[];
  sort: AgentsTree["sort"];
  view: AgentsTree["view"];
}

export interface OrderableSession {
  id: string;
  status: AgentStatus;
  updatedAt: number;
  pinned?: "top" | "bottom" | null;
}

export const emptyState = (): TreeState => ({ folders: [], topOrder: [], sessionOrder: {}, collapsed: [], sort: "manual", view: "normal" });

export const newFolderId = (): string => crypto.randomUUID().replace(/-/g, "").slice(0, 8);

export const strings = (v: unknown): string[] => {
  const out: string[] = [];
  if (Array.isArray(v)) for (const x of v) if (typeof x === "string" && !out.includes(x)) out.push(x);
  return out;
};

const NODE_SEP = "\u0000";

/** Tree node key of a project: the project key, or (`shareProjects` off) `<project key>\0<account id>`. */
export const nodeKeyOf = (project: string, account?: string): string => (account === undefined ? project : `${project}${NODE_SEP}${account}`);

/** The project key of a node key. */
export const projectKeyOf = (node: string): string => node.split(NODE_SEP)[0]!;

const RANK: Record<AgentStatus, number> = { error: 0, "needs-you": 1, running: 2, starting: 2, idle: 3, done: 3, stopped: 4, exited: 4 };

const newest = <T extends OrderableSession>(a: T, b: T) => b.updatedAt - a.updatedAt;

/** The order a project shows its sessions in. Pinned ones hold top/bottom; an empty id is a session still starting. */
export function orderSessions<T extends OrderableSession>(sessions: readonly T[], sort: TreeState["sort"], stored: readonly string[] = []): T[] {
  const top = sessions.filter((s) => s.pinned === "top").sort(newest);
  const bottom = sessions.filter((s) => s.pinned === "bottom").sort(newest);
  const rest = sessions.filter((s) => s.pinned !== "top" && s.pinned !== "bottom");
  let mid: T[];
  if (sort === "recent") mid = rest.sort(newest);
  else if (sort === "actionable") mid = rest.sort((a, b) => RANK[a.status] - RANK[b.status] || newest(a, b));
  else {
    const withId = rest.filter((s) => s.id);
    const byId = new Map(withId.map((s) => [s.id, s]));
    const known = stored.filter((id) => byId.has(id)).map((id) => byId.get(id)!);
    const inStored = new Set(stored);
    const added = withId.filter((s) => !inStored.has(s.id)).sort(newest);
    const idless = rest.filter((s) => !s.id).sort(newest);
    mid = [...idless, ...added, ...known];
  }
  return [...top, ...mid, ...bottom];
}

const lastSegment = (key: string) => key.replace(/\/+$/, "").split("/").pop() ?? key;

const byLabel = (a: string, b: string) => {
  const la = lastSegment(a);
  const lb = lastSegment(b);
  const ia = la.toLowerCase();
  const ib = lb.toLowerCase();
  return ia < ib ? -1 : ia > ib ? 1 : la < lb ? -1 : la > lb ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

/** Top-level order: stored rows first, then the other known projects alphabetically (case-insensitive label). */
export function arrangeTop(state: TreeState, present: readonly string[]): string[] {
  const inFolder = new Set(state.folders.flatMap((f) => f.projects));
  const top = state.topOrder.filter((k) => !inFolder.has(k));
  const seen = new Set(top);
  const rest = [...new Set(present)].filter((k) => !inFolder.has(k) && !seen.has(k)).sort(byLabel);
  return [...top, ...rest];
}

/** Reads stored state: a project stays in its first folder only, duplicates and bad entries are dropped. */
export function normalizeState(s: TreeState): TreeState {
  const inFolder = new Set<string>();
  const ids = new Set<string>();
  const folders: TreeState["folders"] = [];
  for (const f of s.folders) {
    if (ids.has(f.id)) continue;
    ids.add(f.id);
    const projects = strings(f.projects).filter((k) => !inFolder.has(k));
    for (const k of projects) inFolder.add(k);
    folders.push({ id: f.id, name: f.name, projects });
  }
  return { ...s, folders, topOrder: strings(s.topOrder).filter((k) => !inFolder.has(k)) };
}

/** Records the order each displayed project shows: only missing ids are prepended. */
export function freezeOrders(state: TreeState, shown: Record<string, string[]>): TreeState {
  let order = state.sessionOrder;
  for (const [key, ids] of Object.entries(shown)) {
    const cur = order[key] ?? [];
    const have = new Set(cur);
    const missing = ids.filter((id) => id && !have.has(id) && have.add(id));
    if (!missing.length) continue;
    if (order === state.sessionOrder) order = { ...order };
    order[key] = [...missing, ...cur];
  }
  return order === state.sessionOrder ? state : { ...state, sessionOrder: order };
}

export function putSessionFirst(state: TreeState, key: string, id: string): TreeState {
  if (!id) return state;
  const cur = state.sessionOrder[key] ?? [];
  if (cur[0] === id) return state;
  return { ...state, sessionOrder: { ...state.sessionOrder, [key]: [id, ...cur.filter((x) => x !== id)] } };
}

/** `/clear` id change in manual mode: the new id goes directly before the old one (first when the old one is not stored). */
export function replaceClearedId(state: TreeState, key: string, oldId: string, newId: string): TreeState {
  if (state.sort !== "manual" || !newId || oldId === newId) return state;
  const cur = (state.sessionOrder[key] ?? []).filter((x) => x !== newId);
  const at = cur.indexOf(oldId);
  const next = at < 0 ? [newId, ...cur] : [...cur.slice(0, at), newId, ...cur.slice(at)];
  return { ...state, sessionOrder: { ...state.sessionOrder, [key]: next } };
}

/** Swaps `key` with its displayed neighbour in `stored`; null when it is a no-op (not displayed, or past either end). */
export function swapDisplayed(stored: readonly string[], displayed: readonly string[], key: string, dir: -1 | 1): string[] | null {
  const at = displayed.indexOf(key);
  const to = at + dir;
  if (at < 0 || to < 0 || to >= displayed.length) return null;
  const list = [...stored];
  for (const k of displayed) if (!list.includes(k)) list.push(k);
  const shown = new Set(displayed);
  const slots = list.map((k, i) => (shown.has(k) ? i : -1)).filter((i) => i >= 0);
  const from = slots.findIndex((i) => list[i] === key);
  const other = slots[from + dir];
  if (from < 0 || other === undefined) return null;
  const i = slots[from]!;
  [list[i], list[other]] = [list[other]!, list[i]!];
  return list;
}

const cleanName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 80).trim();

export type TreeError = "invalid" | "noop" | "activeView";
export type OpResult = { ok: true; state: TreeState } | { ok: false; error: TreeError };

/** Everything an op may need to know about the live sessions. */
export interface OpContext {
  /** project key -> session ids currently known (for resolving a session's project). */
  projectOfSession(id: string): string | undefined;
}

const str = (v: unknown): v is string => typeof v === "string";

/** Applies one PATCH op to the state; pure. */
export function applyOp(state: TreeState, op: { op: string; [k: string]: unknown }, cx: OpContext): OpResult {
  const fail = (error: TreeError): OpResult => ({ ok: false, error });
  const done = (next: TreeState | null): OpResult => (next ? { ok: true, state: next } : fail("noop"));
  switch (op.op) {
    case "collapse": {
      if (!str(op.key) || !op.key || typeof op.collapsed !== "boolean") return fail("invalid");
      const rest = state.collapsed.filter((k) => k !== op.key);
      return { ok: true, state: { ...state, collapsed: op.collapsed ? [...rest, op.key] : rest } };
    }
    case "sort":
      return op.value === "manual" || op.value === "recent" || op.value === "actionable" ? { ok: true, state: { ...state, sort: op.value } } : fail("invalid");
    case "view":
      return op.value === "normal" || op.value === "active" ? { ok: true, state: { ...state, view: op.value } } : fail("invalid");
    case "freeze": {
      if (!str(op.node) || !Array.isArray(op.ids)) return fail("invalid");
      const key = projectKeyOf(op.node);
      return { ok: true, state: freezeOrders(state, { [key]: strings(op.ids) }) };
    }
    case "newSession":
      return str(op.project) && str(op.id) && op.id ? { ok: true, state: putSessionFirst(state, projectKeyOf(op.project), op.id) } : fail("invalid");
    case "folderCreate": {
      if (!str(op.name)) return fail("invalid");
      const name = cleanName(op.name);
      if (!name) return fail("noop");
      let id = newFolderId();
      while (state.folders.some((f) => f.id === id)) id = newFolderId();
      return { ok: true, state: { ...state, folders: [...state.folders, { id, name, projects: [] }] } };
    }
    case "folderRename": {
      if (!str(op.id) || !str(op.name)) return fail("invalid");
      const name = cleanName(op.name);
      if (!name || !state.folders.some((f) => f.id === op.id)) return fail("noop");
      return { ok: true, state: { ...state, folders: state.folders.map((f) => (f.id === op.id ? { ...f, name } : f)) } };
    }
    case "folderDelete": {
      if (!str(op.id)) return fail("invalid");
      const f = state.folders.find((x) => x.id === op.id);
      if (!f) return fail("noop");
      const members = new Set(f.projects);
      return {
        ok: true,
        state: {
          ...state,
          folders: state.folders.filter((x) => x.id !== f.id),
          collapsed: state.collapsed.filter((k) => k !== `folder:${f.id}`),
          topOrder: [...f.projects, ...state.topOrder.filter((k) => !members.has(k))],
        },
      };
    }
    case "moveToFolder": {
      if (!Array.isArray(op.keys) || (op.folder !== undefined && op.folder !== null && !str(op.folder))) return fail("invalid");
      const folder = op.folder ?? undefined;
      if (folder !== undefined && !state.folders.some((f) => f.id === folder)) return fail("noop");
      const moved = strings(op.keys).map(projectKeyOf).filter((k, i, a) => a.indexOf(k) === i);
      if (!moved.length) return fail("noop");
      const gone = new Set(moved);
      const folders = state.folders.map((f) => {
        const rest = f.projects.filter((k) => !gone.has(k));
        return f.id === folder ? { ...f, projects: [...rest, ...moved] } : { ...f, projects: rest };
      });
      const rest = state.topOrder.filter((k) => !gone.has(k));
      return { ok: true, state: { ...state, folders, topOrder: folder === undefined ? [...rest, ...moved] : rest } };
    }
    case "move": {
      if (state.view === "active") return fail("activeView");
      if (op.dir !== -1 && op.dir !== 1) return fail("invalid");
      if (!str(op.id) || !op.id) return fail("invalid");
      const dir = op.dir as -1 | 1;
      const displayed = strings(op.displayed);
      if (op.kind === "folder") {
        const at = state.folders.findIndex((f) => f.id === op.id);
        const to = at + dir;
        if (at < 0 || to < 0 || to >= state.folders.length) return fail("noop");
        const folders = [...state.folders];
        [folders[at], folders[to]] = [folders[to]!, folders[at]!];
        return { ok: true, state: { ...state, folders } };
      }
      if (op.kind === "project") {
        const key = projectKeyOf(op.id);
        const shown = strings(displayed.map(projectKeyOf));
        const folder = state.folders.find((f) => f.projects.includes(key));
        if (folder) {
          const projects = swapDisplayed(folder.projects, shown, key, dir);
          return done(projects && { ...state, folders: state.folders.map((f) => (f.id === folder.id ? { ...f, projects } : f)) });
        }
        const topOrder = swapDisplayed(state.topOrder, shown, key, dir);
        return done(topOrder && { ...state, topOrder });
      }
      if (op.kind === "session") {
        const project = str(op.project) ? projectKeyOf(op.project) : cx.projectOfSession(op.id) ?? Object.keys(state.sessionOrder).find((k) => state.sessionOrder[k]!.includes(op.id as string));
        if (!project) return fail("noop");
        const next = swapDisplayed(state.sessionOrder[project] ?? [], displayed, op.id, dir);
        return done(next && { ...state, sessionOrder: { ...state.sessionOrder, [project]: next } });
      }
      return fail("invalid");
    }
    default:
      return fail("invalid");
  }
}
