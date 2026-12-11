import type { PanelCtx, PanelRenderer } from "../../types";
import { clear } from "./dom";

/** A panel whose body is redrawn from the latest data on every push. `render` may return a count for the chrome chip. */
export function dataPanel<T>(kind: string, render: (body: HTMLElement, data: T, ctx: PanelCtx) => number | undefined, allowNull = false): PanelRenderer {
  return {
    kind,
    mount(body, ctx) {
      body.classList.add("gj-body");
      return {
        update(data) {
          if (data === undefined || (data === null && !allowNull)) return;
          clear(body);
          ctx.setCount(render(body, data as T, ctx));
        },
        destroy() {
          clear(body);
        },
      };
    },
  };
}
