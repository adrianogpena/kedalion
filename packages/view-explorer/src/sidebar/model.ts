/** Which projects the sidebar shows (explorer.md L68, L76, L144). */
import type { Project } from "@kedalion/contract/explorer";
import type { ExplorerUi } from "../types";

/** The one or two projects shown: the stored ones that still exist, else the first with an expanded set, else the first. */
export function shownTrees(ui: Pick<ExplorerUi, "trees" | "expanded">, list: readonly Project[]): string[] {
  const stored = [...new Set(ui.trees)].filter((id) => list.some((p) => p.id === id)).slice(0, 2);
  if (stored.length) return stored;
  const first = list.find((p) => ui.expanded[p.id]) ?? list[0];
  return first ? [first.id] : [];
}

/** Shows `id` in a slot; a project the other slot shows trades places with it. */
export function pickTree(shown: readonly string[], slot: number, id: string): string[] {
  if (!shown.length) return [id];
  const old = shown[slot];
  return shown.map((x, i) => (i === slot ? id : x === id ? old! : x));
}

/** The project for a second tree: the next one in the list that is not shown. */
export function secondTree(shown: readonly string[], list: readonly Project[]): string | undefined {
  if (shown.length !== 1) return undefined;
  const at = list.findIndex((p) => p.id === shown[0]);
  return list.length > 1 ? list[(at + 1) % list.length]!.id : undefined;
}

/** The trees after a removal: the neighbour takes the place of the removed project. */
export function treesWithout(shown: readonly string[], list: readonly Project[], id: string): string[] {
  const at = list.findIndex((p) => p.id === id);
  const next = (list[at + 1] ?? list[at - 1])?.id;
  return shown.flatMap((x) => (x !== id ? [x] : next && !shown.includes(next) ? [next] : []));
}
