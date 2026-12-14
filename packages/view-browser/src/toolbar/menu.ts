import { openMenuAt } from "@kedalion/nocturne/popover-menu.js";

export interface MenuEntry {
  id?: string;
  label: string;
  icon?: string;
  disabled?: boolean;
  checked?: boolean;
  radio?: boolean;
  hint?: string;
  /** A separator before the item; with no label, the separator alone. */
  sep?: boolean;
  run?(): void;
}

export function buildMenu(entries: readonly MenuEntry[], label?: string): HTMLElement {
  const menu = document.createElement("div");
  menu.className = "nc-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("popover", "auto");
  if (label) menu.setAttribute("aria-label", label);
  for (const e of entries) {
    if (e.sep) {
      const hr = document.createElement("hr");
      hr.className = "nc-menu-sep";
      hr.setAttribute("role", "separator");
      menu.append(hr);
    }
    if (!e.label) continue;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "nc-menu-item";
    if (e.id) b.dataset.action = e.id;
    b.setAttribute("role", e.radio ? "menuitemradio" : e.checked === undefined ? "menuitem" : "menuitemcheckbox");
    if (e.radio || e.checked !== undefined) b.setAttribute("aria-checked", String(e.checked === true));
    b.disabled = !!e.disabled;
    if (e.icon) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "nc-icon");
      svg.setAttribute("aria-hidden", "true");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", `#i-${e.icon}`);
      svg.append(use);
      b.append(svg);
    }
    const span = document.createElement("span");
    span.textContent = e.label;
    b.append(span);
    if (e.hint) {
      const hint = document.createElement("small");
      hint.className = "nc-menu-hint";
      hint.textContent = e.hint;
      b.append(hint);
    }
    b.addEventListener("click", () => {
      if (menu.matches(":popover-open")) menu.hidePopover();
      e.run?.();
    });
    menu.append(b);
  }
  return menu;
}

export function showMenu(menu: HTMLElement, x: number, y: number, returnFocus?: Element | null): void {
  if (typeof menu.showPopover !== "function") return;
  openMenuAt(menu, x, y, returnFocus ?? document.activeElement);
}

export function setItem(menu: HTMLElement, id: string, state: { disabled?: boolean; checked?: boolean }): void {
  const b = menu.querySelector<HTMLButtonElement>(`[data-action="${id}"]`);
  if (!b) return;
  if (state.disabled !== undefined) b.disabled = state.disabled;
  if (state.checked !== undefined) b.setAttribute("aria-checked", String(state.checked));
}

export async function copyText(text: string): Promise<void> {
  const clip = globalThis.navigator?.clipboard;
  if (!clip) throw new Error("no clipboard");
  await clip.writeText(text);
}
