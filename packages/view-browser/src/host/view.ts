import { setting } from "../../../ui/src/core/config";
import { route } from "../../../ui/src/core/router";
import { effect } from "../../../ui/src/core/signal";
import { registerBrowserCommands, type BrowserParts } from "../commands";
import { createCtx, type BrowserCtx } from "../ctx";
import { mountDock } from "../devtools/dock";
import { mountFavorites } from "../favorites";
import { mountOverlays } from "../overlays";
import { mountTabs, tabActions } from "../tabs";
import { mountToolbar } from "../toolbar";
import { mountViewport } from "../viewport";
import "../css/host.css";

export interface BrowserHostDeps {
  /** A ready ctx (tests); by default a ctx over a new stream and store, disposed on unmount. */
  ctx?: BrowserCtx;
}

const PANEL_ID = "br-viewport-panel";

function div(cls: string): HTMLDivElement {
  const d = document.createElement("div");
  d.className = cls;
  return d;
}

function isBlankHome(): boolean {
  const home = setting<string | undefined>("browser.home");
  const t = typeof home === "string" ? home.trim() : "";
  return t === "" || t === "about:blank";
}

/** Drops the `url` param from the address without a history entry, so a remount does not open it again. */
function clearUrlParam(view: string, params: URLSearchParams): void {
  const rest = new URLSearchParams(params);
  rest.delete("url");
  const qs = rest.toString();
  const popped = /^#\/popout\//.test(globalThis.location?.hash ?? "");
  const hash = `#${popped ? "/popout" : ""}/${encodeURIComponent(view)}${qs ? `?${qs}` : ""}`;
  globalThis.history?.replaceState(globalThis.history.state, "", hash);
  route.set({ view, params: rest });
}

/**
 * The Browser view: tab strip, toolbar and the page viewport with the Favorites overlay, the stage and the page menus on top,
 * beside the DevTools dock. A route param `url` opens a `user` tab once. Registers the `browser.*` commands while mounted.
 */
export function mountBrowser(el: HTMLElement, deps: BrowserHostDeps = {}): () => void {
  const ownCtx = !deps.ctx;
  const ctx = deps.ctx ?? createCtx();
  const actions = tabActions(ctx);

  const root = div("br-fill");
  root.setAttribute("data-link-scope", "view:browser");
  const top = document.createElement("header");
  top.className = "nc-top";
  top.append(div("nc-top-end"));
  const strip = div("");
  const bar = div("br-bar");
  const content = div("br-content");
  root.append(top, strip, bar, content);
  el.append(root);

  const offs: Array<() => void> = [];
  offs.push(mountTabs(strip, ctx));
  // Pushed before the viewport, so it is disposed after it.
  const dock = mountDock(content, ctx);
  offs.push(() => dock.dispose());
  const toolbar = mountToolbar(bar, ctx, { devtools: { open: dock.open, toggle: () => dock.toggle() } });
  offs.push(() => toolbar.dispose());

  const vp = mountViewport(dock.work, ctx);
  vp.root.id = PANEL_ID;
  offs.push(() => vp.dispose());

  const fav = div("");
  const stage = vp.root.querySelector(".nc-viewport-stage");
  if (stage) vp.root.insertBefore(fav, stage);
  else vp.root.append(fav);
  offs.push(mountFavorites(fav, ctx));
  offs.push(mountOverlays(vp, ctx));

  offs.push(
    effect(() => {
      const t = ctx.store.activeTab.get();
      fav.hidden = !(t === undefined || t.url === "about:blank");
    }),
  );

  const onNewTab = (): void => {
    void actions.newTab().then(() => {
      if (isBlankHome()) toolbar.focusAddress();
    });
  };
  strip.addEventListener("br-newtab", onNewTab);
  offs.push(() => strip.removeEventListener("br-newtab", onNewTab));

  const parts: BrowserParts = { ctx, actions, focusAddress: () => toolbar.focusAddress(), toggleDevtools: () => dock.toggle() };
  offs.push(registerBrowserCommands(() => parts));

  const takeUrl = (): void => {
    const r = route.get();
    if (r.view !== "browser") return;
    const url = r.params.get("url");
    if (!url) return;
    clearUrlParam(r.view, r.params);
    void ctx.openText(url, { newTab: true });
  };
  takeUrl();
  offs.push(route.subscribe(takeUrl));

  return () => {
    for (const off of offs.reverse()) off();
    if (ownCtx) ctx.dispose();
    root.remove();
  };
}
