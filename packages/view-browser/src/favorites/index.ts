import "@kedalion/nocturne/favorites-list.js";
import "../css/toolbar.css";
import { effect } from "../../../ui/src/core/signal";
import type { BrowserCtx } from "../ctx";
import { browserToolbarStrings as S } from "@kedalion/strings";
import { buildMenu, copyText, showMenu } from "../toolbar/menu";

export interface FavoritesOpts {
  copy?(text: string): Promise<void>;
}

interface FavElement extends Omit<HTMLElement, "remove"> {
  list: string[];
  setup(o: { list: string[]; save(next: string[]): Promise<void>; open(url: string, o: { newTab: boolean }): void }): void;
  draw(): void;
  remove(url: string): void;
  move(url: string, by: number): void;
}

/** The Favorites overlay content. The host (g10) decides when the overlay is shown. */
export function mountFavorites(el: HTMLElement, ctx: BrowserCtx, opts: FavoritesOpts = {}): () => void {
  const copy = opts.copy ?? copyText;
  el.classList.add("br-fav");
  const root = document.createElement("nc-favorites");
  const fe = root as unknown as FavElement;
  root.setAttribute("simple", "");
  root.setAttribute("empty", S.favoritesEmpty);
  root.innerHTML = `<h2>${S.favoritesTitle}</h2><ul class="nc-fav-list"></ul><div class="nc-sr" role="status"></div>`;
  el.append(root);

  fe.setup({
    list: ctx.store.favorites.get(),
    async save(next) {
      if (!(await ctx.store.setFavorites(next))) throw new Error(S.favoritesSaveFailed);
    },
    open: (url, o) => void ctx.openText(url, { newTab: o.newTab }),
  });

  root.addEventListener("nc-fav-menu", (e) => {
    const { url, index, count, x, y } = (e as CustomEvent<{ url: string; index: number; count: number; x: number; y: number }>).detail;
    const menu = buildMenu(
      [
        { id: "remove", label: S.remove, icon: "trash", run: () => fe.remove(url) },
        { id: "up", label: S.moveUp, icon: "arrow-up", disabled: index <= 0, run: () => fe.move(url, -1) },
        { id: "down", label: S.moveDown, icon: "arrow-down", disabled: index >= count - 1, run: () => fe.move(url, 1) },
        {
          id: "copy",
          label: S.copyAddress,
          icon: "copy",
          sep: true,
          run: () =>
            void copy(url).then(
              () => ctx.notice(S.copied),
              () => ctx.error(S.copyFailed),
            ),
        },
      ],
      S.favoriteActions,
    );
    document.body.append(menu);
    menu.addEventListener("toggle", (t) => {
      if ((t as ToggleEvent).newState === "closed") menu.remove();
    });
    showMenu(menu, x, y);
  });

  const stop = effect(() => {
    const list = ctx.store.favorites.get();
    if (list.length === fe.list.length && list.every((u, i) => u === fe.list[i])) return;
    fe.list = list;
    fe.draw();
  });

  return () => {
    stop();
    el.removeChild(root);
    el.classList.remove("br-fav");
  };
}
