import { openMenuAt } from "@kedalion/nocturne/popover-menu.js";
import { route } from "../core/router";

export type RoutableLink = { a: Element; url: string };

export type LinkMenuEntry = { label: string; run(): void };

export type LinkMenuOptions = {
  find(target: EventTarget | null): RoutableLink | undefined;
  entries(link: RoutableLink): LinkMenuEntry[];
};

/** Context menu of routable links (right click, Shift+F10, menu key), one at a time. Returns the cleanup. */
export function mountLinkMenu(opts: LinkMenuOptions): () => void {
  let current: { menu: HTMLElement; link: Element } | undefined;

  const close = (): void => {
    if (!current) return;
    const { menu, link } = current;
    current = undefined;
    const focused = document.activeElement;
    const refocus = !focused || focused === document.body || menu.contains(focused);
    if (typeof menu.hidePopover === "function") {
      try {
        menu.hidePopover();
      } catch {
        // already closed
      }
    }
    menu.remove();
    if (refocus && link.isConnected) (link as HTMLElement).focus({ preventScroll: true });
  };

  const inMenu = (t: EventTarget | null): boolean => !!current && current.menu.contains(t as Node | null);

  const open = (hit: RoutableLink, x: number, y: number): void => {
    close();
    const menu = document.createElement("div");
    menu.className = "nc-menu sh-link-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("popover", "auto");
    const picks = new Map<Element, () => void>();
    for (const entry of opts.entries(hit)) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "nc-menu-item";
      b.setAttribute("role", "menuitem");
      b.textContent = entry.label;
      picks.set(b, entry.run);
      menu.append(b);
    }
    // inside a dialog or popover, so that neither goes inert nor closes
    (hit.a.closest("dialog, [popover]") ?? document.body).append(menu);
    current = { menu, link: hit.a };
    if (typeof menu.showPopover === "function") openMenuAt(menu, x, y, hit.a as HTMLElement);
    // added after openMenuAt: its own click handler has to run while the menu is still in the document
    menu.addEventListener("click", (e) => {
      const item = (e.target as Element).closest(".nc-menu-item");
      const run = item ? picks.get(item) : undefined;
      if (!run) return;
      close();
      run();
    });
    menu.addEventListener("toggle", (e) => {
      if ((e as ToggleEvent).newState === "closed" && current?.menu === menu) close();
    });
    menu.querySelector<HTMLElement>(".nc-menu-item")?.focus();
  };

  const openBelow = (hit: RoutableLink): void => {
    const r = hit.a.getBoundingClientRect();
    open(hit, r.left + 8, r.bottom - 4);
  };

  const swallow = (e: Event): void => {
    e.preventDefault();
    e.stopPropagation();
  };

  const onContext = (e: MouseEvent): void => {
    // the menu key can send a late contextmenu to the item that already has the focus
    if (inMenu(e.target)) return swallow(e);
    if (e.defaultPrevented) return;
    const hit = opts.find(e.target);
    if (!hit) return;
    swallow(e);
    if (e.clientX || e.clientY) open(hit, e.clientX, e.clientY);
    else openBelow(hit);
  };

  const onKey = (e: KeyboardEvent): void => {
    if (current && e.key === "Escape") {
      swallow(e);
      close();
      return;
    }
    if (e.defaultPrevented || (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10"))) return;
    if (inMenu(e.target)) return swallow(e);
    const hit = opts.find(e.target);
    if (!hit) return;
    swallow(e);
    openBelow(hit);
  };

  const onOutside = (e: Event): void => {
    if (current && !inMenu(e.target)) close();
  };

  document.addEventListener("contextmenu", onContext, true);
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("click", onOutside, true);
  document.addEventListener("scroll", onOutside, true);
  const offRoute = route.subscribe(close);

  return () => {
    close();
    offRoute();
    document.removeEventListener("contextmenu", onContext, true);
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("click", onOutside, true);
    document.removeEventListener("scroll", onOutside, true);
  };
}
