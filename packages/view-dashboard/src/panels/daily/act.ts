import type { PanelCtx } from "../../types";
import { h } from "../feeds/dom";

/**
 * Runs an action and applies its reply when it has the data shape, else asks the host to refresh.
 * A failure goes to `notice`.
 */
export function actor<T>(ctx: PanelCtx, guard: (v: unknown) => v is T, apply: (d: T) => void, notice: (text: string) => void) {
  return async (action: string, payload?: unknown): Promise<void> => {
    try {
      const r = await ctx.act(action, payload);
      if (guard(r)) apply(r);
      else await ctx.refresh();
    } catch (e) {
      notice(e instanceof Error ? e.message : String(e));
    }
  };
}

/** A status line under a panel body; `show` replaces the text, an empty text hides it. */
export function noticeLine(): { el: HTMLElement; show(text: string): void } {
  const el = h("div", { class: "fd-foot", role: "status" });
  el.hidden = true;
  return {
    el,
    show(text) {
      el.textContent = text;
      el.hidden = !text;
    },
  };
}
