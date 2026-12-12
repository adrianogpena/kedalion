import { openMenuAt } from "@kedalion/nocturne/popover-menu.js";

export interface MenuEntry {
  label: string;
  hint?: string;
  disabled?: boolean;
  checked?: boolean;
  radio?: boolean;
  sep?: boolean;
  run?: () => void;
}

export interface MenuHost {
  open(entries: MenuEntry[], at: { x: number; y: number }, returnTo: HTMLElement): HTMLElement;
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
    open(entries, at, returnTo) {
      if (current) close(current);
      const menu = document.createElement("div");
      menu.className = "nc-menu br-menu";
      menu.setAttribute("role", "menu");
      menu.setAttribute("popover", "auto");
      for (const e of entries) {
        if (e.sep) {
          const hr = document.createElement("hr");
          hr.className = "nc-menu-sep";
          hr.setAttribute("role", "separator");
          menu.append(hr);
          continue;
        }
        const b = document.createElement("button");
        b.type = "button";
        b.className = "nc-menu-item";
        b.setAttribute("role", e.radio ? "menuitemradio" : "menuitem");
        if (e.radio) b.setAttribute("aria-checked", String(e.checked === true));
        if (e.disabled) b.disabled = true;
        const label = document.createElement("span");
        label.textContent = e.label;
        b.append(label);
        if (e.hint) {
          const h = document.createElement("small");
          h.className = "nc-menu-hint";
          h.textContent = e.hint;
          b.append(h);
        }
        b.addEventListener("click", () => {
          if (e.disabled) return;
          close(menu);
          e.run?.();
        });
        menu.append(b);
      }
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
