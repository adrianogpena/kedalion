/** The files shown lately, newest first. Memory only (explorer.md, Keys and commands: quick open). */
import { type Signal, signal } from "../../../ui/src/core/signal";
import { activeTab } from "../model/layout";
import type { FileRef, Workspace } from "../types";

export const RECENT_MAX = 30;

export interface Recent {
  list: Signal<FileRef[]>;
  dispose(): void;
}

export function createRecent(workspace: Pick<Workspace, "layout">): Recent {
  const list = signal<FileRef[]>([]);
  const note = (): void => {
    const route = activeTab(workspace.layout.get()).route;
    if (route.kind !== "file") return;
    const [first, ...rest] = list.get();
    if (first?.project === route.project && first.path === route.path) return;
    const others = (first ? [first, ...rest] : []).filter((r) => r.project !== route.project || r.path !== route.path);
    list.set([{ project: route.project, path: route.path }, ...others].slice(0, RECENT_MAX));
  };
  note();
  return { list, dispose: workspace.layout.subscribe(note) };
}
