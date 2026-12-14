import { openMenuAt } from "@kedalion/nocturne/popover-menu.js";
import type { MenuEntry } from "./menu";

const SVG = "http://www.w3.org/2000/svg";

function mark(doc: Document, icon: string | undefined): Element {
  if (!icon) {
    const gap = doc.createElement("span");
    gap.className = "nc-menu-mark";
    return gap;
  }
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("class", "nc-icon");
  svg.setAttribute("aria-hidden", "true");
  const use = doc.createElementNS(SVG, "use");
  use.setAttribute("href", `#i-${icon}`);
  svg.append(use);
  return svg;
}

let closeOpen: (() => void) | undefined;

/** Shows the menu at a point, one at a time. Returns its close. */
export function openMenu(doc: Document, label: string, entries: readonly MenuEntry[], x: number, y: number): () => void {
  closeOpen?.();
  const menu = doc.createElement("div");
  menu.className = "nc-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", label);
  menu.setAttribute("popover", "auto");
  const close = (): void => {
    if (closeOpen === close) closeOpen = undefined;
    if (typeof menu.hidePopover === "function" && menu.isConnected && menu.matches(":popover-open")) menu.hidePopover();
    menu.remove();
  };
  for (const entry of entries) {
    if (entry === "sep") {
      const hr = doc.createElement("hr");
      hr.className = "nc-menu-sep";
      menu.append(hr);
      continue;
    }
    const item = doc.createElement("button");
    item.type = "button";
    item.className = "nc-menu-item";
    item.setAttribute("role", "menuitem");
    item.disabled = !!entry.disabled;
    if (entry.danger) item.dataset.variant = "danger";
    if (entry.title) item.title = entry.title;
    item.append(mark(doc, entry.icon), entry.label);
    if (entry.hint) {
      const hint = doc.createElement("small");
      hint.className = "nc-menu-hint";
      hint.textContent = entry.hint;
      item.append(hint);
    }
    item.addEventListener("click", () => {
      // Closed first: closing gives the focus back, and the command may move it on.
      close();
      entry.run();
    });
    menu.append(item);
  }
  const returnTo = doc.activeElement;
  doc.body.append(menu);
  closeOpen = close;
  menu.addEventListener("toggle", (e) => {
    if ((e as ToggleEvent).newState === "closed") close();
  });
  if (typeof menu.showPopover === "function") openMenuAt(menu, x, y, returnTo);
  return close;
}
