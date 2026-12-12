import { renderTabs, wireTabs } from "@kedalion/nocturne/tab-strip.js";
import { openMenuAt } from "@kedalion/nocturne/popover-menu.js";
import "../css/tabs.css";
import { effect } from "../../../ui/src/core/signal";
import type { BrowserCtx } from "../ctx";
import { tabsStrings as S } from "../strings/tabs";
import { tabActions } from "./actions";

export { tabActions } from "./actions";
export type { TabActions } from "./actions";

const PANEL_ID = "br-viewport-panel";

interface Entry {
  id: string;
  label: string;
  icon?: string;
  disabled?: boolean;
  sep?: boolean;
  run(): void;
}

function buildMenu(entries: Entry[]): HTMLElement {
  const menu = document.createElement("div");
  menu.className = "nc-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("popover", "auto");
  menu.setAttribute("aria-label", S.menuLabel);
  for (const e of entries) {
    if (e.sep) {
      const hr = document.createElement("hr");
      hr.className = "nc-menu-sep";
      menu.append(hr);
    }
    const b = document.createElement("button");
    b.type = "button";
    b.className = "nc-menu-item";
    b.dataset.action = e.id;
    b.setAttribute("role", "menuitem");
    b.disabled = !!e.disabled;
    if (e.icon) b.innerHTML = `<svg class="nc-icon" aria-hidden="true"><use href="#i-${e.icon}"/></svg>`;
    const span = document.createElement("span");
    span.textContent = e.label;
    b.append(span);
    b.addEventListener("click", () => {
      if (menu.matches(":popover-open")) menu.hidePopover();
      e.run();
    });
    menu.append(b);
  }
  return menu;
}

async function copy(ctx: BrowserCtx, text: string): Promise<void> {
  try {
    const clip = globalThis.navigator?.clipboard;
    if (!clip) throw new Error("no clipboard");
    await clip.writeText(text);
    ctx.notice(S.copied);
  } catch {
    ctx.error(S.copyFailed);
  }
}

export function mountTabs(el: HTMLElement, ctx: BrowserCtx): () => void {
  const actions = tabActions(ctx);
  const { store } = ctx;
  el.classList.add("nc-tabstrip", "br-strip");

  const list = document.createElement("div");
  list.className = "nc-tabstrip-list nc-ring-inset";
  list.setAttribute("role", "tablist");
  list.setAttribute("aria-label", S.listLabel);

  const plus = document.createElement("button");
  plus.type = "button";
  plus.className = "nc-btn";
  plus.dataset.variant = "quiet";
  plus.dataset.icon = "";
  plus.dataset.size = "sm";
  plus.setAttribute("aria-label", S.newTab);
  plus.title = S.newTab;
  plus.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-plus"/></svg>';
  plus.addEventListener("click", () => el.dispatchEvent(new CustomEvent("br-newtab", { bubbles: true })));
  el.append(list, plus);

  let menu: HTMLElement | undefined;
  const closeMenu = (): void => {
    if (!menu) return;
    if (menu.matches?.(":popover-open")) menu.hidePopover();
    menu.remove();
    menu = undefined;
  };

  const wired = wireTabs(list, {
    onSelect: (id: string) => {
      if (id !== store.activeId.get()) void ctx.call("tabs.activate", { id }).catch((e: unknown) => ctx.error(e instanceof Error ? e.message : S.actionFailed));
    },
    onClose: (ids: string[]) => {
      for (const id of ids) void actions.close(id);
    },
    onMenu: (tabEl: HTMLElement, id: string) => {
      const tab = store.tabs.get().find((t) => t.id === id);
      if (!tab) return;
      const tabs = store.tabs.get();
      const i = tabs.findIndex((t) => t.id === id);
      const others = tabs.filter((t) => t.id !== id && t.pinned === null);
      const right = tabs.slice(i + 1).filter((t) => t.pinned === null);
      const ended = tabs.filter((t) => t.label?.ended === true && t.pinned === null);
      closeMenu();
      menu = buildMenu([
        { id: "reload", label: S.reload, icon: "refresh", run: () => void actions.reload(id) },
        { id: "copy", label: S.copyAddress, icon: "copy", run: () => void copy(ctx, tab.url) },
        { id: "close", label: S.close, icon: "x", sep: true, run: () => void actions.close(id) },
        { id: "others", label: S.closeOthers, disabled: others.length === 0, run: () => void actions.closeOthers(id) },
        { id: "right", label: S.closeRight, disabled: right.length === 0, run: () => void actions.closeRight(id) },
        { id: "ended", label: S.closeEnded, disabled: ended.length === 0, run: () => void actions.closeEnded() },
        { id: "pin", label: tab.pinned === null ? S.pin : S.unpin, icon: "pin", sep: true, run: () => void actions.togglePin(id) },
      ]);
      document.body.append(menu);
      const m = menu;
      m.addEventListener("toggle", (e) => {
        if ((e as Event & { newState?: string }).newState === "closed" && menu === m) {
          m.remove();
          menu = undefined;
        }
      });
      const r = tabEl.getBoundingClientRect();
      if (typeof m.showPopover === "function") openMenuAt(m, r.left, r.bottom, tabEl);
    },
  }) as { others(id: string): string[]; right(id: string): string[] };
  void wired;

  const stop = effect(() => {
    const active = store.activeId.get();
    const tabs = store.tabs.get().map((t) => ({
      id: t.id,
      title: t.title || t.url || S.blankTitle,
      icon: "globe",
      ...(t.favicon ? { iconSrc: t.favicon } : {}),
      spinner: t.loading,
      busy: t.loading,
      pinned: t.pinned !== null,
      attention: t.dialog === true && t.id !== active,
      ...(t.label ? { owner: { label: t.label.text, ended: t.label.ended } } : {}),
    }));
    renderTabs(list, { tabs, active, panelId: PANEL_ID });
  });

  return () => {
    stop();
    closeMenu();
    el.classList.remove("nc-tabstrip", "br-strip");
    list.remove();
    plus.remove();
  };
}
