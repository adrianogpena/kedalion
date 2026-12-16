import type { AgentsTree } from "@kedalion/contract/agents";
import { notify } from "../../../ui/src/core/services";
import { signal, type Signal } from "../../../ui/src/core/signal";
import type { AgentsCtx } from "../ctx";
import { agentsSidebarStrings as S } from "@kedalion/strings";
import { createSearch, type SearchController } from "./search";
import { noFilters, type Filters } from "./filters";
import { trackPrevious, type PreviousState } from "./navigation";

/** The data-focus-scope of the session list; the single-letter list keys fire only inside it. */
export const LIST_FOCUS = "agents-list";

export interface SidebarState {
  query: Signal<string>;
  filters: Signal<Filters>;
  search: SearchController;
  /** Ids shown under the current search and filters, null while nothing is hidden. Set by the sidebar. */
  visible: Signal<ReadonlySet<string> | null>;
  previous: PreviousState;
  anchor?: string;
  /** Moves the selected row one place among its siblings; set by the tree. */
  reorder?: (dir: 1 | -1) => void;
  refs: { search?: HTMLInputElement; list?: HTMLElement };
}

const states = new WeakMap<AgentsCtx, SidebarState>();

/**
 * The sidebar state of a ctx. Kept per ctx, so search, filters and the previous session survive leaving the view and
 * coming back while the ctx lives.
 */
export function stateFor(ctx: AgentsCtx): SidebarState {
  let st = states.get(ctx);
  if (!st) {
    st = {
      query: signal(""),
      filters: signal(noFilters()),
      search: createSearch(ctx, { onFail: () => notify.errorBar("agents.search", S.searchFailed) }),
      visible: signal<ReadonlySet<string> | null>(null),
      previous: {},
      refs: {},
    };
    states.set(ctx, st);
  }
  return st;
}

export const selectedSessionId = (ctx: AgentsCtx): string | undefined => {
  const f = ctx.focus.get();
  return f?.kind === "session" ? f.id : undefined;
};

/** Records the selected session for the previous-session key; call after every focus change. */
export function remember(ctx: AgentsCtx): void {
  const st = stateFor(ctx);
  st.previous = trackPrevious(st.previous, selectedSessionId(ctx));
}

export const rowElements = (st: SidebarState): HTMLElement[] => [...(st.refs.list?.querySelectorAll<HTMLElement>(".nc-tree-row[data-key]") ?? [])];

export const isShown = (el: HTMLElement): boolean => !el.hidden && !el.closest("[hidden]");

export const levelOf = (el: HTMLElement): number => Number(el.getAttribute("aria-level") ?? 1);

/** The row that is selected (aria-selected), else the focused one. */
export function currentRow(st: SidebarState): HTMLElement | undefined {
  const all = rowElements(st).filter(isShown);
  return all.find((r) => r.getAttribute("aria-selected") === "true") ?? all.find((r) => r === document.activeElement);
}

/** Expands every collapsed ancestor of `row` (rows are in document order, ancestors have a lower level). */
export async function reveal(ctx: AgentsCtx, st: SidebarState, row: HTMLElement): Promise<void> {
  const all = rowElements(st);
  let level = levelOf(row);
  const at = all.indexOf(row);
  const keys: string[] = [];
  for (let i = at - 1; i >= 0 && level > 1; i--) {
    const r = all[i]!;
    if (levelOf(r) >= level) continue;
    level = levelOf(r);
    if (r.getAttribute("aria-expanded") === "false" && r.dataset.collapse) keys.push(r.dataset.collapse);
  }
  for (const key of keys) await ctx.store.patchTree({ op: "collapse", key, collapsed: false }).catch(() => undefined);
}

export function focusRow(st: SidebarState, key: string): void {
  const row = rowElements(st).find((r) => r.dataset.key === key);
  if (!row) return;
  row.focus({ preventScroll: true });
  row.scrollIntoView?.({ block: "nearest" });
}

/**
 * Selects a session from a jump (next waiting, previous session, `[` and `]`): opens it, expands its folder and
 * project, scrolls to its row. A target hidden by the filter still opens, with a notice.
 */
export async function jumpTo(ctx: AgentsCtx, id: string, clearKey = "0"): Promise<void> {
  const st = stateFor(ctx);
  ctx.selection.set([id]);
  ctx.open({ kind: "session", id });
  remember(ctx);
  const vis = st.visible.get();
  if (vis && !vis.has(id)) notify.notice(S.hiddenByFilter.replace("{key}", clearKey));
  const key = `s:${id}`;
  const row = rowElements(st).find((r) => r.dataset.key === key);
  if (row) await reveal(ctx, st, row);
  focusRow(st, key);
}

export const nextSort = (s: AgentsTree["sort"]): AgentsTree["sort"] => (s === "manual" ? "recent" : s === "recent" ? "actionable" : "manual");
