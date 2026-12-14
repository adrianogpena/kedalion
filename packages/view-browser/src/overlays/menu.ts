import { openMenuAt } from "@kedalion/nocturne/popover-menu.js";
import { buildMenu, type MenuEntry } from "../toolbar/menu";

export type { MenuEntry };

export interface MenuHost {
  open(entries: MenuEntry[], at: { x: number; y: number }, returnTo: HTMLElement, label?: string): HTMLElement;
  closeAll(): void;
}

/** App menus over the page: one open at a time, all closed by `closeAll`. */
export function createMenuHost(): MenuHost {
  let current: HTMLElement | undefined;

  const close = (menu: HTMLElement): void => {
    try {
      if (typeof menu.hidePopover === "function" && menu.matches(":popover-open")) menu.hidePopover();
    } catch {
      // already closed
    }
    menu.remove();
    if (current === menu) current = undefined;
  };

  return {
    open(entries, at, returnTo, label) {
      if (current) close(current);
      const menu = buildMenu(entries, label);
      menu.classList.add("br-menu");
      // Capture, so the menu is gone before the item runs.
      menu.addEventListener("click", (ev) => {
        const item = (ev.target as Element).closest<HTMLButtonElement>(".nc-menu-item");
        if (item && !item.disabled) close(menu);
      }, true);
      document.body.append(menu);
      menu.addEventListener("toggle", (ev) => {
        if ((ev as ToggleEvent).newState === "closed") close(menu);
      });
      current = menu;
      if (typeof menu.showPopover === "function") openMenuAt(menu, at.x, at.y, returnTo);
      else menu.dataset.open = "";
      return menu;
    },
    closeAll() {
      if (current) close(current);
    },
  };
}
