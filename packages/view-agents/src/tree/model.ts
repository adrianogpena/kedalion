import type { AgentAccount, AgentSessionView, AgentsProject, AgentsTree, AgentsTreePatch, AgentStatus } from "@kedalion/contract/agents";
import { agentsTreeStrings as S } from "@kedalion/strings";

export type TreeProject = Pick<AgentsProject, "key" | "name" | "path">;

const NODE_SEP = "\u0000";

export const folderCollapseKey = (id: string): string => `folder:${id}`;
export const projectCollapseKey = (node: string): string => `project:${node}`;
export const nodeKeyOf = (project: string, account?: string): string => (account === undefined ? project : `${project}${NODE_SEP}${account}`);

const fill = (text: string, vars: Record<string, string | number>): string => text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));

/** The icon variants of a status mark: today's default per display state, plain dots for done, starting, error and exited. */
export type StatusKey = "running" | "agents" | "shell" | "waiting" | "idle" | "stopped" | "done" | "starting" | "error" | "exited";

export function statusKey(s: Pick<AgentSessionView, "status" | "shellOnly"> & { agentsOnly?: unknown }): StatusKey {
  const st = s.status;
  if (st === "needs-you") return "waiting";
  if ((st === "running" || st === "idle") && s.agentsOnly === true) return "agents";
  if (st === "idle" && s.shellOnly) return "shell";
  return st;
}

export function statusLabel(s: Pick<AgentSessionView, "status" | "shellOnly"> & { agentsOnly?: unknown; exitCode?: unknown }): string {
  const key = statusKey(s);
  switch (key) {
    case "agents":
      return S.statusAgentsOnly;
    case "shell":
      return S.statusShellOnly;
    case "running":
      return S.statusWorking;
    case "waiting":
      return S.statusWaiting;
    case "done":
      return S.statusDone;
    case "idle":
      return S.statusIdle;
    case "starting":
      return S.statusStarting;
    case "error":
      return S.statusError;
    case "exited":
      return fill(S.statusExited, { n: typeof s.exitCode === "number" ? s.exitCode : "?" });
    default:
      return S.statusStopped;
  }
}

/** "just now" under a minute, then "{n} min", "{n} h", "{n} d". */
export function elapsed(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60000);
  if (min < 1) return S.justNow;
  if (min < 60) return fill(S.minutes, { n: min });
  const h = Math.floor(min / 60);
  if (h < 24) return fill(S.hours, { n: h });
  return fill(S.days, { n: Math.floor(h / 24) });
}

export function statusTip(s: AgentSessionView, now: number): string {
  let tip = `${statusLabel(s)} · ${elapsed(now - (s.statusSince || s.updatedAt))}`;
  if (s.status === "error" && s.live && s.errorMessage) tip += ` · ${s.errorMessage}`;
  return tip;
}

/** Roll-up priority: Error (error, exited), Waiting for you, Working (running, starting), Done, Idle, Stopped. */
const PRIORITY: Record<AgentStatus, number> = { error: 0, exited: 0, "needs-you": 1, running: 2, starting: 2, done: 3, idle: 4, stopped: 5 };

/** The session whose status a collapsed row shows (highest priority; the first one on a tie). */
export function rollUp(sessions: readonly AgentSessionView[]): AgentSessionView | null {
  let best: AgentSessionView | null = null;
  for (const s of sessions) if (!best || PRIORITY[s.status] < PRIORITY[best.status]) best = s;
  return best;
}

export interface Rolled {
  key: StatusKey;
  label: string;
}

const rolled = (sessions: readonly AgentSessionView[]): Rolled | null => {
  const s = rollUp(sessions);
  return s ? { key: statusKey(s), label: statusLabel(s) } : null;
};

type Category = "error" | "waiting" | "running" | "idle" | "stopped";
const CATEGORY: Record<AgentStatus, Category> = { error: "error", exited: "error", "needs-you": "waiting", done: "waiting", running: "running", starting: "running", idle: "idle", stopped: "stopped" };
const RANK: Record<Category, number> = { error: 0, waiting: 1, running: 2, idle: 3, stopped: 4 };

const newest = (a: AgentSessionView, b: AgentSessionView): number => b.updatedAt - a.updatedAt;

/** A session that has no transcript yet (just started here). */
export const isFresh = (s: AgentSessionView): boolean => !s.id || s.hasTranscript === false || (!s.title && !s.firstPrompt && !s.name && s.launchId !== null);

export function displayName(s: AgentSessionView): string {
  if (s.name) return s.name;
  if (isFresh(s)) return S.newSession;
  return s.displayName || s.id;
}

/** Session order inside a project node: pinned top, the middle by sort, pinned bottom. */
export function orderSessions(sessions: readonly AgentSessionView[], sort: AgentsTree["sort"], stored: readonly string[] = []): AgentSessionView[] {
  const top = sessions.filter((s) => s.pinned === "top").sort(newest);
  const bottom = sessions.filter((s) => s.pinned === "bottom").sort(newest);
  const rest = sessions.filter((s) => s.pinned !== "top" && s.pinned !== "bottom");
  let mid: AgentSessionView[];
  if (sort === "recent") mid = rest.sort(newest);
  else if (sort === "actionable") mid = rest.sort((a, b) => RANK[CATEGORY[a.status]] - RANK[CATEGORY[b.status]] || newest(a, b));
  else {
    const fresh = rest.filter(isFresh).sort(newest);
    const withId = rest.filter((s) => !isFresh(s));
    const byId = new Map(withId.map((s) => [s.id, s]));
    const inStored = new Set(stored);
    const added = withId.filter((s) => !inStored.has(s.id)).sort(newest);
    const known = stored.filter((id) => byId.has(id)).map((id) => byId.get(id)!);
    mid = [...fresh, ...added, ...known];
  }
  return [...top, ...mid, ...bottom];
}

export const isActiveStatus = (s: AgentSessionView): boolean => s.status === "running" || s.status === "starting" || s.status === "needs-you";

export interface TreeFolderRow {
  kind: "folder";
  rowKey: string;
  collapseKey: string;
  id: string;
  name: string;
  depth: number;
  collapsed: boolean;
  rolled: Rolled | null;
  /** Folder ids in the shown order. */
  displayed: string[];
}

export interface TreeProjectRow {
  kind: "project";
  rowKey: string;
  collapseKey: string;
  node: string;
  projectKey: string;
  name: string;
  suffix?: string;
  path: string;
  depth: number;
  collapsed: boolean;
  folder?: string;
  rolled: Rolled | null;
  count: number;
  /** Project keys of this row's container (the folder or the top level), distinct, in shown order. */
  displayed: string[];
}

export interface TreeSessionRow {
  kind: "session";
  rowKey: string;
  id: string;
  session: AgentSessionView;
  projectKey: string;
  node: string;
  depth: number;
  last: boolean;
  name: string;
  owner?: string;
  pin: "top" | "bottom" | null;
  external: boolean;
  hanging: boolean;
  foreign: boolean;
  snippet?: string;
  /** Session ids of this row's node in shown order. */
  displayed: string[];
}

export type TreeRow = TreeFolderRow | TreeProjectRow | TreeSessionRow | { kind: "empty"; rowKey: string; depth: number } | { kind: "divider"; rowKey: string };

export interface BuildInput {
  sessions: readonly AgentSessionView[];
  tree: AgentsTree;
  projects: readonly TreeProject[];
  accounts?: readonly AgentAccount[];
  /** `agents.accounts.shareProjects` (default true): off = one node per (project, account). */
  shareProjects?: boolean;
  /** `agents.accounts.showOwner` (default false). */
  showOwner?: boolean;
  /** `agents.accounts.showAllSessions` (default true): off hides sessions of other accounts. */
  showAllSessions?: boolean;
  /** `agents.maxSessionsPerProject` (default 5). */
  cap?: number;
  /** Ids that stay listed whatever the cap (selected and checked sessions). */
  keep?: ReadonlySet<string>;
  /** A search or filter is active: only these ids are listed, no cap, empty nodes and folders are dropped. */
  visible?: ReadonlySet<string> | null;
  snippets?: ReadonlyMap<string, string>;
}

const compareLabel = (la: string, ka: string, lb: string, kb: string): number => {
  const ia = la.toLowerCase();
  const ib = lb.toLowerCase();
  return ia < ib ? -1 : ia > ib ? 1 : la < lb ? -1 : la > lb ? 1 : ka < kb ? -1 : ka > kb ? 1 : 0;
};

const baseName = (dir: string): string => dir.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? dir;

/** Node label of an account: its email, else its config folder name, else "default". */
export function accountSuffix(account: string, accounts: readonly AgentAccount[]): string {
  const a = accounts.find((x) => x.id === account);
  return a?.email || (a?.dir ? baseName(a.dir) : "") || (a?.label ?? "") || "default";
}

interface Node {
  node: string;
  suffix?: string;
  all: AgentSessionView[];
  shown: AgentSessionView[];
}

/** The sidebar rows: folders, project nodes, sessions, from the stored tree and the live session list. */
export function buildRows(input: BuildInput): TreeRow[] {
  const { tree, accounts = [], keep } = input;
  const share = input.shareProjects ?? true;
  const cap = input.cap ?? 5;
  const filtering = !!input.visible;
  const projects = new Map<string, TreeProject>();
  for (const p of input.projects) if (!projects.has(p.key)) projects.set(p.key, p);

  const perProject = new Map<string, AgentSessionView[]>();
  for (const s of input.sessions) {
    if (!s.project || !projects.has(s.project) || s.archived) continue;
    if (input.showAllSessions === false && s.foreign === true) continue;
    if (input.visible && !input.visible.has(s.id)) continue;
    const list = perProject.get(s.project);
    if (list) list.push(s);
    else perProject.set(s.project, [s]);
  }

  const nodesOf = (key: string): Node[] => {
    const list = perProject.get(key) ?? [];
    const groups = new Map<string, Node>();
    for (const s of list) {
      const account = share || !s.account ? undefined : s.account;
      const node = nodeKeyOf(key, account);
      const g = groups.get(node);
      if (g) g.all.push(s);
      else groups.set(node, { node, suffix: account === undefined ? undefined : accountSuffix(account, accounts), all: [s], shown: [] });
    }
    if (!groups.size) groups.set(key, { node: key, all: [], shown: [] });
    const out = [...groups.values()].sort((a, b) => (a.node === key ? -1 : b.node === key ? 1 : compareLabel(a.suffix ?? "", a.node, b.suffix ?? "", b.node)));
    for (const n of out) {
      let pool = n.all;
      if (!filtering) {
        const listed = new Set([...n.all].sort(newest).slice(0, cap).map((s) => s.id));
        pool = n.all.filter((s) => listed.has(s.id) || s.live || s.status !== "stopped" || keep?.has(s.id));
      }
      n.shown = orderSessions(pool, tree.sort, tree.sessionOrder[key]);
    }
    return filtering ? out.filter((n) => n.shown.length > 0) : out;
  };

  const nodes = new Map<string, Node[]>();
  for (const key of projects.keys()) nodes.set(key, nodesOf(key));
  const latest = (key: string): number => Math.max(0, ...(perProject.get(key) ?? []).map((s) => s.updatedAt));
  const sessionsOf = (keys: readonly string[]): AgentSessionView[] => keys.flatMap((k) => perProject.get(k) ?? []);
  const hasActive = (keys: readonly string[]): boolean => sessionsOf(keys).some(isActiveStatus);
  const alpha = (a: string, b: string): number => compareLabel(projects.get(a)!.name, a, projects.get(b)!.name, b);

  const inFolder = new Set(tree.folders.flatMap((f) => f.items));
  const recent = tree.sort === "recent";
  const folders = tree.folders
    .map((f) => {
      let keys = f.items.filter((k) => projects.has(k));
      if (recent) keys = [...keys].sort((a, b) => latest(b) - latest(a));
      return { id: f.id, name: f.name, keys: keys.filter((k) => !filtering || (nodes.get(k)?.length ?? 0) > 0) };
    })
    .filter((f) => !filtering || f.keys.length > 0);

  const present = [...projects.keys()].filter((k) => !inFolder.has(k) && (!filtering || (nodes.get(k)?.length ?? 0) > 0));
  const stored = tree.topOrder.filter((k) => present.includes(k));
  const seen = new Set(stored);
  const topKeys = [...stored, ...present.filter((k) => !seen.has(k)).sort(alpha)];

  type Item = { type: "folder"; id: string; name: string; keys: string[] } | { type: "project"; key: string };
  let items: Item[] = [...folders.map((f): Item => ({ type: "folder", ...f })), ...topKeys.map((k): Item => ({ type: "project", key: k }))];
  const itemKeys = (it: Item): string[] => (it.type === "folder" ? it.keys : [it.key]);
  if (recent) {
    const at = (it: Item): number => Math.max(0, ...itemKeys(it).map(latest));
    items = items.map((it, i) => ({ it, i })).sort((a, b) => at(b.it) - at(a.it) || a.i - b.i).map((x) => x.it);
  }

  const owner = (s: AgentSessionView): string | undefined => {
    if (!input.showOwner || s.foreign !== true || accounts.length < 2) return undefined;
    const a = accounts.find((x) => x.id === s.account);
    return a?.email ? a.email.split("@")[0] : (a?.label ?? s.account);
  };

  const folderIds = folders.map((f) => f.id);
  const projectRows = (keys: string[], depth: number, folder?: string): TreeRow[] => {
    const out: TreeRow[] = [];
    const displayed = [...new Set(keys)];
    for (const key of keys) {
      const project = projects.get(key)!;
      for (const n of nodes.get(key) ?? []) {
        const collapseKey = projectCollapseKey(n.node);
        const shut = !filtering && tree.collapsed[collapseKey] === true;
        out.push({
          kind: "project",
          rowKey: `p:${n.node}`,
          collapseKey,
          node: n.node,
          projectKey: key,
          name: project.name,
          suffix: n.suffix,
          path: project.path,
          depth,
          collapsed: shut,
          folder,
          rolled: rolled(n.all),
          count: n.all.length,
          displayed,
        });
        if (shut) continue;
        if (!n.shown.length && !filtering) out.push({ kind: "empty", rowKey: `e:${n.node}`, depth: depth + 1 });
        const ids = n.shown.map((s) => s.id);
        n.shown.forEach((s, i) =>
          out.push({
            kind: "session",
            rowKey: `s:${s.id}`,
            id: s.id,
            session: s,
            projectKey: key,
            node: n.node,
            depth: depth + 1,
            last: i === n.shown.length - 1,
            name: displayName(s),
            owner: owner(s),
            pin: s.pinned,
            external: s.external,
            hanging: s.hanging === true,
            foreign: s.foreign === true,
            snippet: input.snippets?.get(s.id),
            displayed: ids,
          }),
        );
      }
    }
    return out;
  };

  const rowsOf = (it: Item): TreeRow[] => {
    if (it.type === "project") return projectRows([it.key], 0);
    const collapseKey = folderCollapseKey(it.id);
    const shut = !filtering && tree.collapsed[collapseKey] === true;
    const row: TreeFolderRow = {
      kind: "folder",
      rowKey: `f:${it.id}`,
      collapseKey,
      id: it.id,
      name: it.name,
      depth: 0,
      collapsed: shut,
      rolled: rolled(sessionsOf(it.keys)),
      displayed: folderIds,
    };
    return shut ? [row] : [row, ...projectRows(it.keys, 1, it.id)];
  };

  // A top-level project item must show its siblings as the displayed list: patch it after the rows exist.
  const rows = tree.view === "active" ? activeRows(items, itemKeys, hasActive, rowsOf) : items.flatMap(rowsOf);
  const topDisplayed = [...new Set(items.filter((i): i is Extract<Item, { type: "project" }> => i.type === "project").map((i) => i.key))];
  for (const r of rows) if (r.kind === "project" && r.folder === undefined) r.displayed = topDisplayed;
  return rows;
}

function activeRows<T>(items: T[], keysOf: (it: T) => string[], hasActive: (keys: string[]) => boolean, rowsOf: (it: T) => TreeRow[]): TreeRow[] {
  const hot = items.filter((it) => hasActive(keysOf(it)));
  const cold = items.filter((it) => !hasActive(keysOf(it)));
  const head = hot.flatMap(rowsOf);
  const tail = cold.flatMap(rowsOf);
  return head.length && tail.length ? [...head, { kind: "divider", rowKey: "divider" }, ...tail] : [...head, ...tail];
}

export type DropResult = { patches: AgentsTreePatch[] } | { error: "activeView" } | null;

/** The patches a drop of row `from` on row `to` writes (same rules as the keys), or null when the drop is not allowed. */
export function dropPatches(rows: readonly TreeRow[], from: string, to: string, view: AgentsTree["view"]): DropResult {
  if (from === to) return null;
  const a = rows.find((r) => "rowKey" in r && r.rowKey === from);
  const b = rows.find((r) => "rowKey" in r && r.rowKey === to);
  if (!a || !b) return null;
  if (view === "active") return { error: "activeView" };
  if (a.kind === "project" && b.kind === "folder") {
    if (a.folder === b.id) return null;
    return { patches: [{ op: "moveToFolder", keys: [a.projectKey], folder: b.id }] };
  }
  let kind: "session" | "project" | "folder";
  let id: string;
  let target: string;
  let displayed: string[];
  if (a.kind === "session" && b.kind === "session") {
    if (a.node !== b.node) return null;
    kind = "session";
    id = a.id;
    target = b.id;
    displayed = [...a.displayed];
  } else if (a.kind === "project" && b.kind === "project") {
    if (a.folder !== b.folder || a.projectKey === b.projectKey) return null;
    kind = "project";
    id = a.projectKey;
    target = b.projectKey;
    displayed = [...a.displayed];
  } else if (a.kind === "folder" && b.kind === "folder") {
    kind = "folder";
    id = a.id;
    target = b.id;
    displayed = [...a.displayed];
  } else return null;
  const from0 = displayed.indexOf(id);
  const to0 = displayed.indexOf(target);
  if (from0 < 0 || to0 < 0) return null;
  const dir: -1 | 1 = to0 > from0 ? 1 : -1;
  const patches: AgentsTreePatch[] = [];
  let at = from0;
  while (at !== to0) {
    patches.push({ op: "move", kind, id, dir, displayed: [...displayed] });
    [displayed[at], displayed[at + dir]] = [displayed[at + dir]!, displayed[at]!];
    at += dir;
  }
  return { patches };
}
