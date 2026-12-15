import { loadUiState, saveUiState } from "../../../ui/src/core/ui-state";
import { sideRenderer } from "../registry";
import { dashboardDialogsStrings as S } from "@kedalion/strings";
import type { SideCtx, SideHost } from "../types";
import { h } from "./modal";

const UI_KEY = "kedalion.dashboard.ui";
export const DEFAULT_SIDE_WIDTH = 575;
export const MIN_SIDE_WIDTH = 280;

export type OpenCtx = Omit<SideCtx, "setTitle" | "close">;
interface Entry {
  type: string;
  arg: unknown;
  key: string;
  ctx: OpenCtx;
  title?: string;
}

export interface SideHostExt extends SideHost {
  /** Pushes on the stack instead of replacing it; the header then shows Back. */
  push(type: string, arg: unknown, ctx: OpenCtx): void;
  /** Closes when the open entry no longer has a live origin (panel removed, layout switched). */
  closeIfOrphan(live: (e: { type: string; arg: unknown }) => boolean): void;
  toggle(): void;
  isOpen(): boolean;
  width(): number;
}

const clampWidth = (w: number): number => Math.max(MIN_SIDE_WIDTH, Math.min(Math.round(globalThis.innerWidth * 0.7) || w, w));

export function mountSideHost(el: HTMLElement): SideHostExt {
  el.classList.add("db-sidehost");
  const split = h("div", "db-split", { role: "separator", "aria-orientation": "vertical", tabindex: "0", "aria-label": S.sideResize });
  const side = h("aside", "nc-host-side", { "data-side-host": "" });
  const scrim = h("div", "db-scrim", { "data-side-scrim": "" });
  split.hidden = side.hidden = scrim.hidden = true;
  el.append(scrim, split, side);
  scrim.addEventListener("pointerdown", () => close());

  let width = DEFAULT_SIDE_WIDTH;
  let stack: Entry[] = [];
  let last: Entry[] = [];
  let mounted: { destroy(): void } | undefined;
  let gone = false;
  const listeners: Array<(open: boolean) => void> = [];
  const changed = (): void => listeners.forEach((cb) => cb(!side.hidden));
  const apply = (): void => void el.style.setProperty("--side-w", `${width}px`);
  apply();

  void loadUiState<Record<string, unknown>>(UI_KEY)
    .then((s) => {
      if (gone || typeof s?.sideWidth !== "number") return;
      width = clampWidth(s.sideWidth);
      apply();
    })
    .catch(() => {});

  const persist = async (): Promise<void> => {
    try {
      const cur = (await loadUiState<Record<string, unknown>>(UI_KEY)) ?? {};
      saveUiState(UI_KEY, { ...cur, sideWidth: width });
    } catch {
      // ui state is best effort
    }
  };

  const unmount = (): void => {
    mounted?.destroy();
    mounted = undefined;
  };

  const render = (): void => {
    unmount();
    const e = stack.at(-1);
    if (!e) return;
    const r = sideRenderer(e.type);
    if (!r) {
      hide();
      return;
    }
    const head = h("header");
    if (stack.length > 1) {
      const back = h("button", "nc-btn", { type: "button", "data-size": "sm", "data-variant": "quiet", "data-icon": "", "data-sd": "back", "aria-label": S.sideBack });
      back.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-left"/></svg>';
      back.addEventListener("click", () => {
        stack.pop();
        render();
      });
      head.append(back);
    }
    const title = h("h3", "", {}, e.title ?? S.sideDefaultTitle);
    const x = h("button", "nc-btn", { type: "button", "data-size": "sm", "data-variant": "quiet", "data-icon": "", "data-sd": "close", "aria-label": S.sideClose });
    x.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-x"/></svg>';
    x.addEventListener("click", close);
    head.append(title, x);
    const body = h("div", "nc-host-side-body");
    side.replaceChildren(head, body);
    split.hidden = side.hidden = scrim.hidden = false;
    const ctx: SideCtx = {
      config: e.ctx.config,
      act: e.ctx.act,
      setTitle(t) {
        e.title = t;
        title.textContent = t;
      },
      close,
    };
    mounted = r.mount(body, e.arg, ctx);
    changed();
  };

  function hide(): void {
    unmount();
    side.replaceChildren();
    split.hidden = side.hidden = scrim.hidden = true;
    changed();
  }

  function close(): void {
    if (stack.length) last = [...stack];
    stack = [];
    hide();
  }

  const entry = (type: string, arg: unknown, ctx: OpenCtx): Entry => ({ type, arg, ctx, key: `${type}:${JSON.stringify(arg) ?? ""}` });

  const open = (type: string, arg: unknown, ctx: OpenCtx): void => {
    if (!sideRenderer(type)) return;
    const e = entry(type, arg, ctx);
    if (!side.hidden && stack.at(-1)?.key === e.key) return close();
    stack = [e];
    last = [e];
    render();
  };

  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape" || side.hidden || ev.defaultPrevented) return;
    if (document.querySelector("dialog[open]")) return;
    close();
  };
  document.addEventListener("keydown", onKey);

  let drag: { x: number; w: number } | undefined;
  const set = (w: number): void => {
    width = clampWidth(w);
    apply();
  };
  split.addEventListener("pointerdown", (ev) => {
    drag = { x: ev.clientX, w: width };
    try {
      split.setPointerCapture(ev.pointerId);
    } catch {
      // not capturable
    }
  });
  split.addEventListener("pointermove", (ev) => {
    if (drag) set(drag.w + drag.x - ev.clientX);
  });
  split.addEventListener("pointerup", () => {
    if (!drag) return;
    drag = undefined;
    void persist();
  });
  split.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
    ev.preventDefault();
    set(width + (ev.key === "ArrowLeft" ? 24 : -24));
    void persist();
  });

  return {
    open,
    close,
    push(type, arg, ctx) {
      if (!sideRenderer(type)) return;
      if (side.hidden) return open(type, arg, ctx);
      stack.push(entry(type, arg, ctx));
      last = [...stack];
      render();
    },
    closeIfOrphan(live) {
      const e = stack.at(-1);
      if (!side.hidden && e && !live(e)) close();
    },
    toggle() {
      if (!side.hidden) return close();
      if (!last.length) return;
      stack = [...last];
      render();
    },
    isOpen: () => !side.hidden,
    onChange: (cb) => void listeners.push(cb),
    width: () => width,
    destroy() {
      gone = true;
      document.removeEventListener("keydown", onKey);
      unmount();
      split.remove();
      scrim.remove();
      side.remove();
      el.classList.remove("db-sidehost");
    },
  };
}
