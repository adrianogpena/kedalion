import { saveSetting, setting } from "../../../ui/src/core/config";
import { registerCommand } from "../../../ui/src/core/registry";
import { go } from "../../../ui/src/core/router";
import { notify } from "../../../ui/src/core/services";
import type { KeyCommand } from "../../../ui/src/keys/bindings";
import type { AgentsCtx } from "../ctx";
import { agentsSidebarStrings as S } from "@kedalion/strings";
import { noFilters } from "./filters";
import { nextWaiting, startedCandidates, stepRow, stepStarted, toggleCheck, waitingCandidates } from "./navigation";
import {
  currentRow,
  focusRow,
  isShown,
  jumpTo,
  levelOf,
  LIST_FOCUS,
  nextSort,
  rowElements,
  selectedSessionId,
  stateFor,
} from "./state";

export { LIST_FOCUS };

/** Clears filters, search text and the running search (`0`). */
export function clearFilters(ctx: AgentsCtx): void {
  const st = stateFor(ctx);
  st.filters.set(noFilters());
  st.query.set("");
  st.search.cancel();
}

/** Moves the selection one visible row; rows select and open as they are reached, stopping at the ends. */
export function moveRow(ctx: AgentsCtx, delta: 1 | -1): void {
  const st = stateFor(ctx);
  const rows = rowElements(st).filter(isShown);
  const cur = currentRow(st);
  const key = stepRow(
    rows.map((r) => r.dataset.key!),
    cur?.dataset.key,
    delta,
  );
  const target = rows.find((r) => r.dataset.key === key);
  if (!target || target === cur) return;
  target.focus({ preventScroll: true });
  target.click();
  if (key === undefined) return;
  focusRow(st, key);
  setTimeout(() => focusRow(st, key), 0);
}

/** Space: checks the row and moves to the next one. */
export function multiSelect(ctx: AgentsCtx): void {
  const id = selectedSessionId(ctx);
  if (!id) return;
  ctx.selection.set(toggleCheck(ctx.selection.get(), id));
  const st = stateFor(ctx);
  st.anchor = id;
  const rows = rowElements(st).filter(isShown);
  const cur = currentRow(st);
  const next = rows[rows.indexOf(cur!) + 1];
  if (!cur || !next) return;
  const keep = ctx.selection.get();
  next.focus({ preventScroll: true });
  next.click();
  if (next.dataset.key?.startsWith("s:")) ctx.selection.set(keep);
}

export function collapseRow(ctx: AgentsCtx): void {
  const st = stateFor(ctx);
  const cur = currentRow(st);
  if (!cur) return;
  if (cur.getAttribute("aria-expanded") === "true" && cur.dataset.collapse) {
    void ctx.store.patchTree({ op: "collapse", key: cur.dataset.collapse, collapsed: true }).catch(() => undefined);
    return;
  }
  const rows = rowElements(st).filter(isShown);
  const lvl = levelOf(cur);
  if (lvl <= 1) return;
  const parent = rows
    .slice(0, rows.indexOf(cur))
    .reverse()
    .find((r) => levelOf(r) < lvl);
  if (!parent) return;
  parent.focus({ preventScroll: true });
  parent.click();
}

export function expandRow(ctx: AgentsCtx): void {
  const cur = currentRow(stateFor(ctx));
  if (cur?.getAttribute("aria-expanded") === "false" && cur.dataset.collapse) {
    void ctx.store.patchTree({ op: "collapse", key: cur.dataset.collapse, collapsed: false }).catch(() => undefined);
  }
}

/** `[` and `]`: step over non-stopped session rows in row order, those inside collapsed nodes included. */
export function stepStartedSession(ctx: AgentsCtx, dir: 1 | -1): void {
  const st = stateFor(ctx);
  const byId = new Map(ctx.store.sessions.get().map((s) => [s.id, s]));
  const rowIds = rowElements(st)
    .filter((r) => r.dataset.key?.startsWith("s:"))
    .map((r) => r.dataset.key!.slice(2));
  const ids = rowIds.length ? rowIds : ctx.store.sessions.get().map((s) => s.id);
  const id = stepStarted(startedCandidates(ids, byId), selectedSessionId(ctx), dir);
  if (!id) {
    notify.notice(S.noStarted);
    return;
  }
  void jumpTo(ctx, id);
}

export function previousSession(ctx: AgentsCtx): void {
  const prev = stateFor(ctx).previous.previous;
  if (!prev || !ctx.store.sessions.get().some((s) => s.id === prev)) {
    notify.notice(S.noPrevious);
    return;
  }
  void jumpTo(ctx, prev);
}

export function goNextWaiting(ctx: AgentsCtx): void {
  const id = nextWaiting(waitingCandidates(ctx.store.sessions.get()), selectedSessionId(ctx));
  if (!id) {
    notify.notice(S.noWaiting);
    return;
  }
  void jumpTo(ctx, id);
}

export function focusList(ctx: AgentsCtx): void {
  const st = stateFor(ctx);
  if (ctx.ui.get().sidebarHidden) ctx.ui.set({ ...ctx.ui.get(), sidebarHidden: false });
  const rows = rowElements(st).filter(isShown);
  const target = rows.find((r) => r.getAttribute("aria-selected") === "true") ?? rows.find((r) => r.tabIndex === 0) ?? rows[0];
  if (target) target.focus({ preventScroll: true });
  else st.refs.list?.focus();
}

/** Registers the navigation, filter and search commands of the agents view (session actions are `registerActionCommands`). Returns the cleanup. */
export function registerSidebarCommands(ctx: AgentsCtx): () => void {
  const off: Array<() => void> = [];
  const add = (id: string, title: string, keys: string[], run: () => void | Promise<void>, focus?: string): void => {
    const def: KeyCommand = { id: `agents.${id}`, title, scope: "agents", keys, ...(focus ? { focus } : {}), run };
    off.push(registerCommand(def));
  };
  const list = (id: string, title: string, keys: string[], run: () => void | Promise<void>): void => add(id, title, keys, run, LIST_FOCUS);
  const st = stateFor(ctx);

  list("toggleSidebar", S.cmdToggleSidebar, ["B"], () => ctx.ui.set({ ...ctx.ui.get(), sidebarHidden: !ctx.ui.get().sidebarHidden }));
  add("nextWaiting", S.cmdNextWaiting, ["Ctrl+Shift+J"], () => goNextWaiting(ctx));
  list("clearFilters", S.cmdClearFilters, ["0"], () => clearFilters(ctx));
  list("cycleSort", S.cmdCycleSort, ["Shift+S"], async () => {
    const tree = ctx.store.tree.get();
    if (tree) await ctx.store.patchTree({ op: "sort", value: nextSort(tree.sort) }).catch(() => undefined);
  });
  list("viewMode", S.cmdViewMode, ["T"], async () => {
    const tree = ctx.store.tree.get();
    if (tree) await ctx.store.patchTree({ op: "view", value: tree.view === "normal" ? "active" : "normal" }).catch(() => undefined);
  });
  list("previousSession", S.cmdPrevious, ["`"], () => previousSession(ctx));
  list("prevStarted", S.cmdPrevStarted, ["["], () => stepStartedSession(ctx, -1));
  list("nextStarted", S.cmdNextStarted, ["]"], () => stepStartedSession(ctx, 1));
  list("moveUp", S.cmdMoveUp, ["K"], () => moveRow(ctx, -1));
  list("moveDown", S.cmdMoveDown, ["J"], () => moveRow(ctx, 1));
  list("reorderUp", S.cmdReorderUp, ["Shift+K"], () => st.reorder?.(-1));
  list("reorderDown", S.cmdReorderDown, ["Shift+J"], () => st.reorder?.(1));
  list("collapse", S.cmdCollapse, ["H"], () => collapseRow(ctx));
  list("expand", S.cmdExpand, ["L"], () => expandRow(ctx));
  list("multiSelect", S.cmdMultiSelect, ["Space"], () => multiSelect(ctx));
  list("search", S.cmdSearch, ["/"], () => st.refs.search?.focus());
  add("focusList", S.cmdFocusList, ["Ctrl+Q"], () => focusList(ctx));
  list("help", S.cmdHelp, ["Shift+?"], () => go("settings", { page: "keybindings" }));
  list("config", S.cmdConfig, ["Shift+C"], () => go("settings", { page: "agents" }));
  list("usage", S.cmdUsage, [], () => ctx.open({ kind: "usage" }));
  list("skills", S.cmdSkills, ["W"], () => ctx.open({ kind: "skills" }));
  list("trajectory", S.cmdTrajectory, ["V"], () => {
    const id = selectedSessionId(ctx);
    if (id) ctx.open({ kind: "insight", tab: "trajectory", sessionId: id });
    else notify.notice(S.selectSession);
  });
  add("toggleDnd", S.cmdToggleDnd, [], async () => {
    const on = !setting<boolean>("agents.doNotDisturb");
    await saveSetting({ agents: { doNotDisturb: on } });
    notify.notice(on ? S.dndOn : S.dndOff);
  });
  add("reopenSections", S.cmdReopenSections, [], () => ctx.ui.set({ ...ctx.ui.get(), sections: { ...ctx.ui.get().sections, hidden: [] } }));

  return () => {
    for (const u of off) u();
  };
}
