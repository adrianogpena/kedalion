/** The project list of a tree header: pick, reorder, add, edit, remove. */
import type { Project } from "@kedalion/contract/explorer";
import { dragSort } from "@kedalion/nocturne/drag-sort.js";
import { html } from "@kedalion/nocturne/escaping.js";
import { openMenuAt } from "@kedalion/nocturne/popover-menu.js";
import { explorerSidebarStrings as S } from "@kedalion/strings";

export interface PickerActions {
  pick(id: string): void;
  add(): void;
  edit(project: Project): void;
  remove(project: Project): void;
  /** All ids in their new order. */
  order(ids: string[]): void;
}

export const icon = (name: string) => html`<svg class="nc-icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const item = (act: string, name: string, label: string, danger = false) =>
  html`<button class="nc-menu-item" type="button" role="menuitem" data-act="${act}" ${danger ? html`data-variant="danger"` : ""}>${icon(name)}${label}</button>`;

/** Opens the list below `anchor`. Returns its close. */
export function openPicker(anchor: HTMLElement, projects: readonly Project[], current: Project, actions: PickerActions): () => void {
  const doc = anchor.ownerDocument;
  const menu = doc.createElement("div");
  menu.className = "nc-menu ex-picker";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", S.project);
  menu.setAttribute("popover", "auto");
  const sortable = projects.length > 1;
  menu.innerHTML = String(html`<div role="group" aria-label="${S.projects}" ${sortable ? html`title="${S.orderHint}"` : ""}>${projects.map(
    (p) => html`<button class="nc-menu-item ${sortable ? "nc-sort-item" : ""}" type="button" role="menuitemradio" aria-checked="${p.id === current.id}" data-id="${p.id}"><span class="nc-menu-mark"></span><span class="ex-picker-item"><span class="nc-trunc">${p.name}</span><small class="nc-trunc">${p.path}</small></span></button>`,
  )}</div><hr class="nc-menu-sep">${item("add", "plus", S.add)}${item("edit", "pencil", S.edit(current.name))}${item("remove", "trash", S.remove(current.name), true)}`);

  const group = menu.firstElementChild as HTMLElement;
  let sort: { destroy(): void } | undefined;
  if (sortable) {
    sort = dragSort(group, { onDrop: (ids: string[]) => actions.order(ids), label: (el: HTMLElement) => projects.find((p) => p.id === el.dataset.id)?.name ?? "" });
    // Alt with an arrow moves the project; the menu would also move the focus.
    group.addEventListener("keydown", (e) => {
      if (e.altKey) e.stopPropagation();
    });
  }

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    anchor.setAttribute("aria-expanded", "false");
    sort?.destroy();
    if (typeof menu.hidePopover === "function" && menu.isConnected && menu.matches(":popover-open")) menu.hidePopover();
    menu.remove();
  };
  menu.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>(".nc-menu-item");
    if (!el) return;
    // Closed first: closing gives the focus back, and the command may move it on.
    close();
    if (el.dataset.id) actions.pick(el.dataset.id);
    else if (el.dataset.act === "add") actions.add();
    else if (el.dataset.act === "edit") actions.edit(current);
    else actions.remove(current);
  });
  menu.addEventListener("toggle", (e) => {
    if ((e as ToggleEvent).newState === "closed") close();
  });
  doc.body.append(menu);
  anchor.setAttribute("aria-expanded", "true");
  const at = anchor.getBoundingClientRect();
  if (typeof menu.showPopover === "function") openMenuAt(menu, at.left, at.bottom + 4, anchor);
  return close;
}
