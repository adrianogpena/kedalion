import "@kedalion/nocturne/address-bar.js";
import "../css/toolbar.css";
import { saveSetting, setting } from "../../../ui/src/core/config";
import { rpc, type RouteShape } from "../../../ui/src/core/rpc";
import { effect, type Signal } from "../../../ui/src/core/signal";
import type { BrowserCtx } from "../ctx";
import { browserToolbarStrings as S } from "@kedalion/strings";
import { buildMenu, copyText, setItem, showMenu } from "./menu";
import { FAVORITES_MAX, isHttp, isLearned, originOf, toggleSite } from "./sites";

export interface ToolbarOpts {
  devtools?: { open: Signal<boolean>; toggle(): void };
  openExternal?(url: string): Promise<unknown>;
  copy?(text: string): Promise<void>;
  knowledge?: { get(): string[]; save(list: string[]): Promise<void> };
}

export interface ToolbarHandle {
  focusAddress(): void;
  dispose(): void;
}

function btn(act: string, label: string, icon: string, extra = ""): string {
  return `<button class="nc-btn${act === "star" ? " br-star" : ""}" data-variant="quiet" data-icon data-size="sm" type="button" data-act="${act}" aria-label="${label}" title="${label}"${extra}><svg class="nc-icon" aria-hidden="true"><use href="#i-${icon}"/></svg></button>`;
}

function message(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export function mountToolbar(el: HTMLElement, ctx: BrowserCtx, opts: ToolbarOpts = {}): ToolbarHandle {
  const openExternal = opts.openExternal ?? ((url: string) => rpc<RouteShape>("link.openExternal", { url }));
  const copy = opts.copy ?? copyText;
  const knowledge = opts.knowledge ?? {
    get: () => setting<string[] | undefined>("browser.knowledgeSites") ?? [],
    save: (list: string[]) => saveSetting({ browser: { knowledgeSites: list } }),
  };

  const bar = document.createElement("div");
  bar.className = "br-toolbar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", S.toolbarLabel);
  bar.innerHTML =
    btn("back", S.back, "arrow-left") +
    btn("forward", S.forward, "arrow-right") +
    btn("reload", S.reload, "refresh") +
    `<div class="br-addr"><nc-address raw data-safety="local"><svg class="nc-icon nc-address-mark" aria-hidden="true"><use href="#i-globe"/></svg><input class="nc-address-input" type="text" inputmode="url" spellcheck="false" autocomplete="off" aria-label="${S.address}" placeholder="${S.addressPlaceholder}"></nc-address>` +
    btn("star", S.starAdd, "star", ' aria-pressed="false"') +
    `</div>` +
    btn("devtools", S.devtools, "devtools", ' aria-pressed="false"') +
    btn("more", S.more, "more");
  el.append(bar);

  const q = <T extends HTMLElement>(act: string): T => bar.querySelector<T>(`[data-act="${act}"]`)!;
  const addr = bar.querySelector<HTMLElement>("nc-address")!;
  const input = bar.querySelector<HTMLInputElement>("input")!;
  const reloadBtn = q<HTMLButtonElement>("reload");
  const starBtn = q<HTMLButtonElement>("star");

  const tabNow = () => ctx.store.activeTab.get();
  const urlNow = (): string => tabNow()?.url ?? "";

  const menu = buildMenu(
    [
      { id: "external", label: S.openExternal, icon: "external", run: () => void openOut() },
      { id: "copy", label: S.copyAddress, icon: "copy", run: () => void copyOut() },
      { id: "newtab", label: S.newTab, icon: "plus", sep: true, run: () => void newTab() },
      { id: "learn", label: S.learnSite, icon: "code", checked: false, sep: true, run: () => void learn() },
    ],
    S.more,
  );
  el.append(menu);

  const run = async (fn: () => Promise<unknown>, fallback: string): Promise<void> => {
    try {
      await fn();
    } catch (e) {
      ctx.error(message(e, fallback));
    }
  };

  async function openOut(): Promise<void> {
    const url = urlNow();
    if (!isHttp(url)) return;
    try {
      await openExternal(url);
    } catch {
      ctx.error(S.externalFailed);
    }
  }

  async function copyOut(): Promise<void> {
    const url = urlNow();
    if (!url || url === "about:blank") return;
    try {
      await copy(url);
      ctx.notice(S.copied);
    } catch {
      ctx.error(S.copyFailed);
    }
  }

  async function newTab(): Promise<void> {
    await ctx.openText("", { newTab: true });
    focusAddress();
  }

  async function learn(): Promise<void> {
    const origin = originOf(urlNow());
    if (!origin) return;
    const next = toggleSite(knowledge.get(), origin);
    if (!next) {
      ctx.notice(S.learnFull);
      return;
    }
    try {
      await knowledge.save(next);
    } catch {
      ctx.error(S.learnFailed);
    }
    syncMenu();
  }

  async function toggleStar(): Promise<void> {
    const url = urlNow();
    if (!isHttp(url)) return;
    const list = ctx.store.favorites.get();
    if (list.includes(url)) {
      if (!(await ctx.store.setFavorites(list.filter((u) => u !== url)))) ctx.error(S.favoritesSaveFailed);
      return;
    }
    if (list.length >= FAVORITES_MAX) {
      ctx.notice(S.favoritesFull);
      return;
    }
    if (!(await ctx.store.setFavorites([...list, url]))) ctx.error(S.favoritesSaveFailed);
  }

  function syncMenu(): void {
    const url = urlNow();
    const origin = originOf(url);
    setItem(menu, "external", { disabled: !isHttp(url) });
    setItem(menu, "copy", { disabled: !url || url === "about:blank" });
    setItem(menu, "learn", { disabled: !origin, checked: origin ? isLearned(knowledge.get(), origin) : false });
  }

  const tab = (): { id: string; canGoBack: boolean; canGoForward: boolean; loading: boolean } | undefined => tabNow();
  const nav = (action: "back" | "forward" | "reload" | "stop"): Promise<void> => {
    const t = tab();
    if (!t) return Promise.resolve();
    return run(() => ctx.call("tabs.navigate", { id: t.id, action }), S.reload);
  };

  bar.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("[data-act]");
    if (!b || b.disabled) return;
    switch (b.dataset.act) {
      case "back":
        void nav("back");
        break;
      case "forward":
        void nav("forward");
        break;
      case "reload":
        void nav(tab()?.loading ? "stop" : "reload");
        break;
      case "star":
        void toggleStar();
        break;
      case "devtools":
        opts.devtools?.toggle();
        break;
      case "more": {
        syncMenu();
        const r = b.getBoundingClientRect();
        showMenu(menu, r.left, r.bottom + 4, b);
        break;
      }
    }
  });

  addr.addEventListener("nc-navigate", (e) => {
    const text = (e as CustomEvent<{ url: string }>).detail.url;
    void ctx.openText(text);
  });

  const setIcon = (b: HTMLElement, icon: string): void => b.querySelector("use")?.setAttribute("href", `#i-${icon}`);

  const stop = effect(() => {
    const t = ctx.store.activeTab.get();
    const favorites = ctx.store.favorites.get();
    const dev = opts.devtools?.open.get() ?? false;
    const url = t?.url ?? "";
    q<HTMLButtonElement>("back").disabled = !t || !t.canGoBack;
    q<HTMLButtonElement>("forward").disabled = !t || !t.canGoForward;
    const loading = !!t?.loading;
    reloadBtn.disabled = !t;
    setIcon(reloadBtn, loading ? "stop" : "refresh");
    const rl = loading ? S.stop : S.reload;
    reloadBtn.setAttribute("aria-label", rl);
    reloadBtn.title = rl;
    const ok = isHttp(url);
    const starred = ok && favorites.includes(url);
    starBtn.disabled = !ok;
    starBtn.setAttribute("aria-pressed", String(starred));
    const sl = starred ? S.starRemove : S.starAdd;
    starBtn.setAttribute("aria-label", sl);
    starBtn.title = sl;
    setIcon(starBtn, starred ? "star-filled" : "star");
    const devBtn = q<HTMLButtonElement>("devtools");
    devBtn.disabled = !opts.devtools || !t;
    devBtn.setAttribute("aria-pressed", String(!!opts.devtools && !!t && dev));
    addr.setAttribute("aria-busy", String(loading));
    addr.setAttribute("value", url === "about:blank" ? "" : url);
    syncMenu();
  });

  function focusAddress(): void {
    const f = (addr as unknown as { focusAddress?: () => void }).focusAddress;
    if (f) f.call(addr);
    else input.focus();
  }

  return {
    focusAddress,
    dispose() {
      stop();
      if (menu.matches(":popover-open")) menu.hidePopover();
      bar.remove();
      menu.remove();
    },
  };
}
