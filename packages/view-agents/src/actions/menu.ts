import { openMenuAt } from "@kedalion/nocturne/popover-menu.js";
import type { AgentsCtx } from "../ctx";
import type { ActionMenuItem } from "./model";
import { sessionActions } from "./session";

/** Builds the popover element of a menu: one `.nc-menu-item` button per entry. */
export function buildMenu(items: readonly ActionMenuItem[]): HTMLElement {
  const menu = document.createElement("div");
  menu.className = "nc-menu ag-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("popover", "auto");
  for (const it of items) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "nc-menu-item";
    b.setAttribute("role", "menuitem");
    b.dataset.action = it.id;
    if (it.danger) b.setAttribute("data-variant", "danger");
    if (it.disabled) b.disabled = true;
    const label = document.createElement("span");
    label.textContent = it.label;
    b.append(label);
    if (it.hint) {
      const h = document.createElement("small");
      h.className = "nc-menu-hint";
      h.textContent = it.hint;
      b.append(h);
    }
    b.addEventListener("click", () => {
      if (menu.matches(":popover-open")) menu.hidePopover();
      it.run();
    });
    menu.append(b);
  }
  return menu;
}

/** Opens the row context menu at `at`. `ids`: the checked session ids, else the row's own id. */
export function openRowMenu(ctx: AgentsCtx, ids: string[], at: { x: number; y: number }): HTMLElement | undefined {
  const items = sessionActions(ctx).menuFor(ids);
  if (!items.length) return undefined;
  const menu = buildMenu(items);
  document.body.append(menu);
  menu.addEventListener("toggle", (e) => {
    if ((e as ToggleEvent).newState === "closed") menu.remove();
  });
  openMenuAt(menu, at.x, at.y);
  return menu;
}
