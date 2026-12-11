import { el, icon } from "../../../ui/src/overlays/dom";

export type MenuEntry =
  | { sep: true }
  | { group: string }
  | { label: string; run(): void; icon?: string; danger?: boolean; disabled?: boolean; hint?: string };

let current: { menu: HTMLElement; off: () => void } | undefined;

export function closeMenu(): void {
  current?.off();
  current = undefined;
}

/** Context menu at a viewport position; closes on a click elsewhere, Escape or a pick. */
export function openMenu(entries: readonly MenuEntry[], x: number, y: number, restoreFocus?: HTMLElement, anchorRight?: number): HTMLElement {
  closeMenu();
  const menu = el("div", "nc-menu db-menu", { role: "menu" });
  menu.style.cssText = `position:fixed;left:${Math.max(0, x)}px;top:${Math.max(0, y)}px;margin:0;min-width:200px;z-index:50`;
  for (const e of entries) {
    if ("sep" in e) {
      menu.append(el("hr", "nc-menu-sep"));
      continue;
    }
    if ("group" in e) {
      menu.append(el("span", "nc-label db-menu-group", {}, e.group));
      continue;
    }
    const b = el("button", "nc-menu-item", { role: "menuitem", type: "button", ...(e.danger ? { "data-variant": "danger" } : {}) }, "");
    if (e.disabled) b.disabled = true;
    b.append(e.icon ? icon(e.icon) : el("span", "nc-menu-mark"), document.createTextNode(e.label));
    if (e.hint) b.append(el("small", "nc-menu-hint", {}, e.hint));
    b.addEventListener("click", () => {
      closeMenu();
      restoreFocus?.focus?.();
      e.run();
    });
    menu.append(b);
  }
  const buttons = (): HTMLButtonElement[] => [...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  menu.addEventListener("keydown", (ev) => {
    const bs = buttons();
    const i = bs.indexOf(document.activeElement as HTMLButtonElement);
    if (ev.key === "ArrowDown") bs[(i + 1) % bs.length]?.focus();
    else if (ev.key === "ArrowUp") bs[(i - 1 + bs.length) % bs.length]?.focus();
    else if (ev.key === "Home") bs[0]?.focus();
    else if (ev.key === "End") bs.at(-1)?.focus();
    else if (ev.key === "Escape") {
      ev.stopPropagation();
      closeMenu();
      restoreFocus?.focus?.();
      return;
    } else return;
    ev.preventDefault();
  });
  const outside = (ev: Event): void => {
    if (!menu.contains(ev.target as Node)) closeMenu();
  };
  menu.setAttribute("popover", "manual");
  document.body.append(menu);
  menu.showPopover?.();
  const box = menu.getBoundingClientRect();
  const edge = 8;
  if (box.right > window.innerWidth - edge) {
    const flipped = anchorRight === undefined ? window.innerWidth - edge : Math.min(anchorRight, window.innerWidth - edge);
    menu.style.left = `${Math.max(0, flipped - box.width)}px`;
  }
  if (box.bottom > window.innerHeight - edge) menu.style.top = `${Math.max(0, window.innerHeight - edge - box.height)}px`;
  setTimeout(() => document.addEventListener("pointerdown", outside, true), 0);
  current = {
    menu,
    off: () => {
      document.removeEventListener("pointerdown", outside, true);
      menu.remove();
    },
  };
  buttons()[0]?.focus();
  return menu;
}

export function openMenuAt(entries: readonly MenuEntry[], anchor: HTMLElement): HTMLElement {
  const r = anchor.getBoundingClientRect();
  return openMenu(entries, r.left, r.bottom + 4, anchor, r.right);
}
