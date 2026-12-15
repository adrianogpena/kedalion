/** `explorer_layout`: save, restore and the assembly of the whole state (explorer.md L181-185, L343-351). */
import type { JournalEntry, Project } from "@kedalion/contract/explorer";
import { RpcError } from "../../../ui/src/core/rpc";
import { languageFor } from "../model/kinds";
import { addTab, closeTabs, MAX_DEPTH, MAX_PANES, newTab, singlePane } from "../model/layout";
import { explorerPersistStrings as S } from "@kedalion/strings";
import type { ExplorerState, FileRef, Layout, Pane, Route, SplitNode, StateDeps, Tab, TextBuffer } from "../types";
import { createBuffers } from "./buffers";
import { createChanges } from "./changes";
import { createNames } from "./names";
import { createProjects } from "./projects";
import { createUiState, type UiStateIo } from "./ui";
import { createWorkspace } from "./workspace";

const SAVE_MS = 500;
/** The hidden root that is never listed as a project. */
const TICKETS = "kedalion-tickets";
const REFUSALS = new Set(["invalid", "forbidden", "notfound"]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string";
const optional = (v: unknown): boolean => v === undefined || typeof v === "string";

const tabsOf = (l: Layout<Route>): Tab<Route>[] => l.panes.flatMap((p) => p.tabs);
const blankTab = (): Tab<Route> => newTab<Route>({ kind: "untitled", lang: "text" });
const welcomeTab = (): Tab<Route> => newTab<Route>({ kind: "welcome" });
const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const isFile = (r: Route, ref: { project?: string; path?: string }): boolean => r.kind === "file" && r.project === ref.project && r.path === ref.path;

function refersTo(r: Route, projects: ReadonlySet<string>): boolean {
  if (r.kind === "diff") return projects.has(r.left.project) || projects.has(r.right.project);
  return r.kind !== "welcome" && r.kind !== "untitled" && projects.has(r.project);
}

function storedRoute(r: Route): Route {
  if (r.kind !== "untitled") return r;
  const { text: _text, ...rest } = r;
  return rest;
}

/** The stored form: no history, no dirty flag, no untitled text. */
export function storedLayout(layout: Layout<Route>): Record<string, unknown> {
  return {
    focused: layout.focused,
    panes: layout.panes.map((p) => ({
      id: p.id,
      active: p.active,
      tabs: p.tabs.map((t) => ({ id: t.id, route: storedRoute(t.route), ...(t.preview ? { preview: true } : {}) })),
    })),
    ...(layout.tree ? { tree: layout.tree } : {}),
  };
}

/** Null when a field has a wrong type or the project is unknown. */
function parseRoute(v: unknown, known: ReadonlySet<string>): Route | null {
  if (!isRecord(v)) return null;
  const ref = (r: unknown): FileRef | null => {
    if (!isRecord(r)) return null;
    const { project, path } = r;
    if (!isString(project) || !isString(path) || (project !== TICKETS && !known.has(project))) return null;
    return { project, path };
  };
  switch (v.kind) {
    case "welcome":
      return { kind: "welcome" };
    case "untitled": {
      const { lang, target, saved } = v;
      if (!isString(lang) || !optional(target) || (saved !== undefined && typeof saved !== "boolean")) return null;
      return { kind: "untitled", lang, ...(isString(target) ? { target } : {}), ...(saved === undefined ? {} : { saved }) };
    }
    case "file":
    case "changes": {
      const at = ref(v);
      return at && { kind: v.kind, ...at };
    }
    case "terminal": {
      const at = ref(v);
      if (!at || !optional(v.session)) return null;
      return { kind: "terminal", ...at, ...(isString(v.session) ? { session: v.session } : {}) };
    }
    case "diff": {
      const left = ref(v.left);
      const right = ref(v.right);
      return left && right && { kind: "diff", left, right };
    }
    default:
      return null;
  }
}

function parseTree(v: unknown, depth: number): SplitNode | null {
  if (!isRecord(v)) return null;
  if (isString(v.pane)) return { pane: v.pane };
  const { dir, children, sizes } = v;
  if ((dir !== "row" && dir !== "column") || depth > MAX_DEPTH) return null;
  if (!Array.isArray(children) || !Array.isArray(sizes) || children.length < 2 || sizes.length !== children.length) return null;
  if (!sizes.every((s): s is number => typeof s === "number" && s > 0)) return null;
  if (Math.abs((sizes as number[]).reduce((a, b) => a + b, 0) - 1) > 0.01) return null;
  const parsed = children.map((c) => parseTree(c, depth + 1));
  return parsed.every((c) => c !== null) ? { dir, children: parsed as SplitNode[], sizes: [...(sizes as number[])] } : null;
}

const leaves = (node: SplitNode): string[] => ("pane" in node ? [node.pane] : node.children.flatMap(leaves));

/** Null when nothing valid is left. */
export function parseLayout(json: unknown, known: ReadonlySet<string>): Layout<Route> | null {
  if (!isRecord(json) || !Array.isArray(json.panes)) return null;
  const ids = new Set<string>();
  const fresh = (id: unknown): id is string => isString(id) && id !== "" && !ids.has(id);
  const panes: Pane<Route>[] = [];
  for (const p of json.panes as unknown[]) {
    if (panes.length === MAX_PANES) break;
    if (!isRecord(p) || !fresh(p.id) || !Array.isArray(p.tabs)) continue;
    const tabs: Tab<Route>[] = [];
    for (const t of p.tabs as unknown[]) {
      if (!isRecord(t) || !fresh(t.id)) continue;
      const route = parseRoute(t.route, known);
      if (!route) continue;
      ids.add(t.id);
      tabs.push({ id: t.id, route, back: [], forward: [], ...(t.preview === true ? { preview: true } : {}) });
    }
    if (!tabs.length) continue;
    ids.add(p.id);
    panes.push({ id: p.id, tabs, active: tabs.find((t) => t.id === p.active)?.id ?? tabs[0]!.id });
  }
  if (!panes.length) return null;
  const focused = panes.find((p) => p.id === json.focused)?.id ?? panes[0]!.id;
  const tree = parseTree(json.tree, 1);
  if (tree) {
    const named = leaves(tree);
    const once = new Set(named);
    if (named.length === panes.length && panes.every((p) => once.has(p.id))) return { panes, focused, tree };
  }
  return { panes, focused };
}

/** The tab each journal row reopens in; a row without one stays recovered. */
function matchRows(layout: Layout<Route>, rows: JournalEntry[]): Map<string, JournalEntry> {
  const tabs = tabsOf(layout);
  const out = new Map<string, JournalEntry>();
  for (const row of rows) {
    const free = tabs.filter((t) => !out.has(t.id));
    const tab =
      row.project !== undefined && row.path !== undefined
        ? (free.find((t) => t.id === row.tabId && isFile(t.route, row)) ?? free.find((t) => isFile(t.route, row)))
        : free.find((t) => t.id === row.tabId && t.route.kind === "untitled");
    if (tab) out.set(tab.id, row);
  }
  return out;
}

/** The stored layout with what the journal and `explorer.restoreTabs` change in it. */
function restoredLayout(layout: Layout<Route>, targets: Map<string, JournalEntry>, restoreTabs: boolean): Layout<Route> {
  const routeOf = (t: Tab<Route>): Route => {
    const r = t.route;
    if (r.kind !== "untitled") return r;
    // `target` and `saved` come back only with journal text.
    const row = targets.get(t.id);
    if (!row) return { kind: "untitled", lang: r.lang };
    const target = row.untitled?.target;
    return { kind: "untitled", lang: row.untitled?.lang ?? r.lang, ...(target === undefined ? {} : { target }) };
  };
  const next = { ...layout, panes: layout.panes.map((p) => ({ ...p, tabs: p.tabs.map((t) => ({ ...t, route: routeOf(t) })) })) };
  if (restoreTabs) return next;
  const dirty = [...targets.values()];
  const clean = tabsOf(next).filter((t) => t.route.kind === "file" && !dirty.some((row) => isFile(t.route, row)));
  return closeTabs(
    next,
    clean.map((t) => t.id),
    blankTab,
  );
}

export function createExplorerState(deps: StateDeps, io: UiStateIo): ExplorerState {
  let disposed = false;
  let restored = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The layout as the server last had it. */
  let sent = "";
  let saving: Promise<void> = Promise.resolve();
  let offLayout = () => {};
  let offProjects = () => {};

  const report = (error: unknown, text: string) => {
    if (error instanceof RpcError && REFUSALS.has(error.kind)) deps.notify.notice(error.message);
    else deps.notify.errorBar("explorer", text);
  };

  let listed: Promise<unknown> = Promise.resolve();
  const projects = createProjects({
    onTopic: deps.onTopic,
    call: ((name, input) => {
      const reply = deps.call(name, input);
      if (name === "projects.list") listed = reply;
      return reply;
    }) as StateDeps["call"],
  });
  const ui = createUiState(io);
  const changes = createChanges(deps);
  const names = createNames(deps, changes);
  const buffers = createBuffers(deps, { changes, projects, names });
  const workspace = createWorkspace(deps, { buffers, projects });

  function saveLayout(): Promise<void> {
    clearTimeout(timer);
    if (!restored || disposed) return saving;
    const json = storedLayout(workspace.layout.get());
    const text = JSON.stringify(json);
    if (text === sent) return saving;
    sent = text;
    return (saving = saving.then(async () => {
      try {
        await deps.call("explorer.layout.set", { json });
      } catch (error) {
        sent = "";
        report(error, S.layoutSaveFailed);
      }
    }));
  }

  function schedule(): void {
    clearTimeout(timer);
    timer = setTimeout(() => void saveLayout(), SAVE_MS);
  }

  function dropCompare(ids: ReadonlySet<string>): void {
    const compared = workspace.compareWith.get();
    if (compared && ids.has(compared.project)) workspace.compareWith.set(undefined);
  }

  /** Projects removed elsewhere: their tabs close unasked, dirty drafts stay as untitled buffers. */
  async function vanished(gone: Project[]): Promise<void> {
    const roots = new Map(gone.map((p) => [p.id, p.path.replace(/[\\/]+$/, "")]));
    const ids = new Set(roots.keys());
    const kept = new Set<TextBuffer>();
    for (const tab of tabsOf(workspace.layout.get())) {
      const b = buffers.of(tab.id);
      const ref = b?.ref.get();
      if (tab.route.kind !== "file" || !b || !ref || !ids.has(ref.project) || !b.dirty.get() || kept.has(b)) continue;
      kept.add(b);
      const meta = b.meta.get();
      const draft = b.text.get();
      buffers.restore(
        {
          tabId: tab.id,
          untitled: { lang: languageFor(baseName(ref.path), undefined, draft) ?? "text", target: `${roots.get(ref.project)}/${ref.path}` },
          ...(meta ? { encoding: meta.encoding, eol: meta.eol } : {}),
          draft,
          savedAt: deps.now(),
        },
        tab.id,
      );
    }
    // Turns the routes of the detached tabs into untitled ones.
    workspace.update((l) => l);
    dropCompare(ids);
    await workspace.closeWhere((r) => refersTo(r, ids), { ask: false });
    for (const id of ids) ui.forget(id);
    await buffers.flush();
  }

  async function restore(): Promise<void> {
    const [, , stored] = await Promise.all([
      listed.then(
        () => {},
        (error) => {
          if (!projects.loaded.get()) report(error, S.projectsFailed);
        },
      ),
      ui.load(),
      deps.call("explorer.layout.get", {}).then(
        (reply) => ({ ok: true, json: reply.json }),
        (error) => {
          report(error, S.layoutFailed);
          return { ok: false, json: null };
        },
      ),
      buffers.loadJournal(),
    ]);
    if (disposed) return;

    // Without a project list no route is dropped: the next save would lose them all.
    const known: ReadonlySet<string> = projects.loaded.get()
      ? new Set(projects.list.get().map((p) => p.id))
      : ({ has: () => true } as unknown as ReadonlySet<string>);
    let layout = parseLayout(stored.json, known);
    let targets = new Map<string, JournalEntry>();
    if (layout) {
      targets = matchRows(layout, buffers.recovered.get());
      layout = restoredLayout(layout, targets, deps.setting<boolean>("explorer.restoreTabs") !== false);
    }
    for (const [tabId, row] of targets) buffers.restore(row, tabId);

    const firstUse = stored.ok && stored.json == null;
    const recovered = buffers.recovered.get().length > 0;
    if (!layout) layout = singlePane(firstUse || recovered ? welcomeTab() : blankTab());
    else if (recovered && !tabsOf(layout).some((t) => t.route.kind === "welcome")) layout = addTab(layout, welcomeTab());
    const next = layout;
    workspace.update(() => next);

    let present = projects.list.get();
    offProjects = projects.list.subscribe((list) => {
      const gone = present.filter((p) => !list.some((x) => x.id === p.id));
      present = list;
      if (gone.length) void vanished(gone).catch((error) => report(error, S.restoreFailed));
    });

    restored = true;
    // After a failed read the stored layout is only replaced once something changes.
    sent = JSON.stringify(stored.ok ? stored.json : storedLayout(workspace.layout.get()));
    offLayout = workspace.layout.subscribe(schedule);
    if (sent !== JSON.stringify(storedLayout(workspace.layout.get()))) schedule();
  }

  const ready = restore().catch((error) => report(error, S.restoreFailed));

  return {
    deps,
    projects,
    ui,
    changes,
    names,
    buffers,
    workspace,
    ready,
    async removeProject(id) {
      await ready;
      const ids = new Set([id]);
      if (!(await workspace.closeWhere((r) => refersTo(r, ids)))) return false;
      dropCompare(ids);
      for (const row of buffers.recovered.get()) if (row.project === id) await buffers.discardRecovered(row.tabId);
      await buffers.flush();
      ui.forget(id);
      try {
        await projects.remove(id);
      } catch (error) {
        report(error, S.removeFailed);
        return false;
      }
      return true;
    },
    async flush(opts) {
      await Promise.all([buffers.flush(opts), saveLayout(), ui.flush()]);
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      offLayout();
      offProjects();
      workspace.dispose();
      buffers.dispose();
      names.dispose();
      changes.dispose();
      projects.dispose();
    },
  };
}
