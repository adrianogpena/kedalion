import { renderTabs, wireTabs } from "@kedalion/nocturne/tab-strip.js";
import "../css/tabs.css";
import { effect } from "../../../ui/src/core/signal";
import type { BrowserCtx } from "../ctx";
import { browserTabsStrings as S } from "@kedalion/strings";
import { createMenuHost } from "../overlays/menu";
import { tabActions } from "./actions";

export { tabActions } from "./actions";
export type { TabActions } from "./actions";

const PANEL_ID = "br-viewport-panel";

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
  plus.className = "nc-btn br-plus";
  plus.dataset.variant = "quiet";
  plus.dataset.icon = "";
  plus.dataset.size = "sm";
  plus.setAttribute("aria-label", S.newTab);
  plus.title = S.newTab;
  plus.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-plus"/></svg>';
  plus.addEventListener("click", () => el.dispatchEvent(new CustomEvent("br-newtab", { bubbles: true })));
  el.append(list, plus);

  const menus = createMenuHost();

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
      const r = tabEl.getBoundingClientRect();
      menus.open([
        { id: "reload", label: S.reload, icon: "refresh", run: () => void actions.reload(id) },
        { id: "copy", label: S.copyAddress, icon: "copy", run: () => void copy(ctx, tab.url) },
        { id: "copyid", label: S.copyId, icon: "copy", run: () => void copy(ctx, tab.id) },
        { id: "close", label: S.close, icon: "x", sep: true, run: () => void actions.close(id) },
        { id: "others", label: S.closeOthers, disabled: others.length === 0, run: () => void actions.closeOthers(id) },
        { id: "right", label: S.closeRight, disabled: right.length === 0, run: () => void actions.closeRight(id) },
        { id: "ended", label: S.closeEnded, disabled: ended.length === 0, run: () => void actions.closeEnded() },
        { id: "pin", label: tab.pinned === null ? S.pin : S.unpin, icon: "pin", sep: true, run: () => void actions.togglePin(id) },
      ], { x: r.left, y: r.bottom }, tabEl, S.menuLabel);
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
    menus.closeAll();
    el.classList.remove("nc-tabstrip", "br-strip");
    list.remove();
    plus.remove();
  };
}
