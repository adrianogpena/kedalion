import type { AgentSessionView } from "@kedalion/contract/agents";
import { bucketOf } from "./filters";

export const sessionKey = (id: string): string => `s:${id}`;

/**
 * The key to select after a rebuild. The selected key itself while it survives (also when a filter hides it: `alive` holds
 * the keys that still exist); else the first surviving row that followed it in the old list; else the nearest preceding one;
 * else the first session row; else the first row.
 */
export function reselect(oldKeys: readonly string[], selected: string, alive: ReadonlySet<string>, next: readonly string[]): string | undefined {
  if (alive.has(selected)) return selected;
  const here = new Set(next);
  const at = oldKeys.indexOf(selected);
  if (at >= 0) {
    for (let i = at + 1; i < oldKeys.length; i++) if (here.has(oldKeys[i]!)) return oldKeys[i];
    for (let i = at - 1; i >= 0; i--) if (here.has(oldKeys[i]!)) return oldKeys[i];
  }
  return next.find((k) => k.startsWith("s:")) ?? next[0];
}

export interface PreviousState {
  current?: string;
  previous?: string;
}

/** A changed selected session makes the remembered one the previous. Non-session selections (undefined) are ignored. */
export function trackPrevious(state: PreviousState, selected: string | undefined): PreviousState {
  if (!selected || selected === state.current) return state;
  return { current: selected, previous: state.current };
}

/** Ids of session rows `[` and `]` can land on: not stopped, in row order. */
export function startedCandidates(rowIds: readonly string[], byId: ReadonlyMap<string, AgentSessionView>): string[] {
  return rowIds.filter((id) => {
    const s = byId.get(id);
    return !!s && bucketOf(s) !== "stopped";
  });
}

/** Next candidate (previous for dir -1), wrapping; a current that is no candidate gives the first (last for -1). */
export function stepStarted(candidates: readonly string[], current: string | undefined, dir: 1 | -1): string | undefined {
  if (!candidates.length) return undefined;
  const at = current === undefined ? -1 : candidates.indexOf(current);
  if (at < 0) return dir === 1 ? candidates[0] : candidates[candidates.length - 1];
  return candidates[(at + dir + candidates.length) % candidates.length];
}

/** Ordered next-waiting candidates: needs-you, then error and exited, then unseen done; each group oldest first. */
export function waitingCandidates(sessions: readonly AgentSessionView[]): string[] {
  const since = (s: AgentSessionView): number => s.statusSince || s.updatedAt;
  const group = (pred: (s: AgentSessionView) => boolean): string[] =>
    sessions
      .filter((s) => !s.archived && pred(s))
      .sort((a, b) => since(a) - since(b))
      .map((s) => s.id);
  return [...group((s) => s.status === "needs-you"), ...group((s) => s.status === "error" || s.status === "exited"), ...group((s) => s.status === "done")];
}

/** The candidate after the selected one, wrapping; the first when the selection is no candidate. */
export function nextWaiting(candidates: readonly string[], current: string | undefined): string | undefined {
  if (!candidates.length) return undefined;
  const at = current === undefined ? -1 : candidates.indexOf(current);
  return candidates[(at + 1) % candidates.length];
}

/** Ids between `anchor` and `to` (inclusive) in `order`; just `[to]` when the anchor is missing. */
export function rangeIds(order: readonly string[], anchor: string | undefined, to: string): string[] {
  const a = anchor === undefined ? -1 : order.indexOf(anchor);
  const b = order.indexOf(to);
  if (b < 0) return [];
  if (a < 0) return [to];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** Ctrl+click: adds or removes `id`. */
export const toggleId = (selection: readonly string[], id: string): string[] => (selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id]);

/**
 * Space: checks `id`. A selection that is only the focused row counts as unchecked (it is shown without a check),
 * so Space keeps it and adds nothing to uncheck; otherwise it toggles.
 */
export function toggleCheck(selection: readonly string[], id: string): string[] {
  if (!selection.includes(id)) return [...selection, id];
  if (selection.length === 1) return [...selection];
  return selection.filter((x) => x !== id);
}

/** Step `delta` in `order` from `current` without wrapping; the first row when none is current. */
export function stepRow(order: readonly string[], current: string | undefined, delta: 1 | -1): string | undefined {
  if (!order.length) return undefined;
  const at = current === undefined ? -1 : order.indexOf(current);
  if (at < 0) return order[0];
  return order[Math.max(0, Math.min(order.length - 1, at + delta))];
}
