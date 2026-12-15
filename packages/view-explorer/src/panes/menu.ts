/** The menu of one tab (explorer.md L174). */
import { BROWSER_TYPES, extensionOf, type MenuEntry } from "../actions/menu";
import { explorerPanesStrings as S } from "@kedalion/strings";
import type { CloseMode, FileRef, Layout, Route } from "../types";

export interface TabCommands {
  close(tabId: string, mode: CloseMode): void;
  pin(tabId: string): void;
  split(tabId: string, side: "right" | "down"): void;
  move(tabId: string, pane: string, index?: number): void;
  reveal(ref: FileRef): void;
  openInBrowser(ref: FileRef): void;
  copyPath(ref: FileRef, full: boolean): void;
}

/** `inTree`: the project is listed, so its files can be revealed. */
export function tabMenu(layout: Layout<Route>, tabId: string, inTree: (project: string) => boolean, cmd: TabCommands): MenuEntry[] {
  const at = layout.panes.findIndex((p) => p.tabs.some((t) => t.id === tabId));
  const pane = layout.panes[at];
  if (!pane) return [];
  const index = pane.tabs.findIndex((t) => t.id === tabId);
  const tab = pane.tabs[index]!;
  const last = pane.tabs.length - 1;
  const ref = tab.route.kind === "file" ? { project: tab.route.project, path: tab.route.path } : undefined;
  const next = layout.panes[(at + 1) % layout.panes.length]!;
  return [
    { label: S.close, icon: "x", hint: "Delete", run: () => cmd.close(tabId, "one") },
    { label: S.closeOthers, disabled: last === 0, run: () => cmd.close(tabId, "others") },
    { label: S.closeRight, disabled: index === last, run: () => cmd.close(tabId, "right") },
    { label: S.closeSaved, disabled: pane.tabs.every((t) => t.dirty), run: () => cmd.close(tabId, "saved") },
    { label: S.closeAll, run: () => cmd.close(tabId, "all") },
    "sep",
    ...(tab.preview ? [{ label: S.keepOpen, icon: "pin", run: () => cmd.pin(tabId) }] : []),
    { label: S.splitRight, icon: "split-right", run: () => cmd.split(tabId, "right") },
    { label: S.splitDown, icon: "split-down", run: () => cmd.split(tabId, "down") },
    { label: S.moveLeft, icon: "arrow-left", disabled: index === 0, run: () => cmd.move(tabId, pane.id, index - 1) },
    { label: S.moveRight, icon: "arrow-right", disabled: index === last, run: () => cmd.move(tabId, pane.id, index + 1) },
    ...(next === pane ? [] : [{ label: S.moveNext, run: () => cmd.move(tabId, next.id) }]),
    "sep",
    { label: S.reveal, icon: "reveal", disabled: !ref || !inTree(ref.project), run: () => ref && cmd.reveal(ref) },
    ...(ref && BROWSER_TYPES.has(extensionOf(ref.path)) ? [{ label: S.openInBrowser, icon: "globe", run: () => cmd.openInBrowser(ref) }] : []),
    { label: S.copyFullPath, icon: "copy", disabled: !ref, run: () => ref && cmd.copyPath(ref, true) },
    { label: S.copyPath, disabled: !ref, run: () => ref && cmd.copyPath(ref, false) },
  ];
}
