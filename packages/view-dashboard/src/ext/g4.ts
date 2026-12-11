/**
 * g4: panel config dialog, Add panel (catalog + presets), side-panel host. Spec dashboard.md L14-29 (config form,
 * side panel), L30-39 (presets). Mock: dashboard.js:362-437, dashboard.css:119-134,160-183.
 *
 * `addPanel` takes an optional second argument (the kind ids already on the layout) so single-instance kinds are
 * disabled; `mountSideHost` returns a `SideHostExt` (push, closeIfOrphan, toggle, isOpen, width).
 */
import { addPanel } from "../dialogs/add-panel";
import { configure } from "../dialogs/configure";
import { mountSideHost } from "../dialogs/side-host";
import type { DialogsApi, LayoutItem, PanelKind } from "../types";

export type { SideHostExt } from "../dialogs/side-host";
export { addPanel, configure, mountSideHost };

export const dialogs: DialogsApi = {
  configure: (item: LayoutItem, kind: PanelKind, layoutId: string) => configure(item, kind, layoutId),
  addPanel: (kinds: readonly PanelKind[], present?: ReadonlySet<string>) => addPanel(kinds, present),
  mountSideHost: (el: HTMLElement) => mountSideHost(el),
};
