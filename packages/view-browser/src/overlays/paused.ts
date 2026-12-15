import { effect } from "../../../ui/src/core/signal";
import type { BrowserCtx } from "../ctx";
import { browserOverlaysStrings as S } from "@kedalion/strings";

/** The one-line bar over the page while the active tab is paused at a breakpoint. */
export function mountPaused(ctx: BrowserCtx, host: HTMLElement): () => void {
  let tab: string | undefined;

  host.replaceChildren();
  const label = document.createElement("span");
  label.textContent = S.paused;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "nc-btn";
  btn.dataset.size = "sm";
  btn.textContent = S.resume;
  btn.addEventListener("click", () => {
    const id = tab;
    if (id === undefined) return;
    ctx.call("debugger.resume", { tab: id }).catch((e: unknown) => ctx.error(e instanceof Error && e.message ? e.message : S.resumeFailed));
  });
  host.append(label, btn);
  host.hidden = true;

  const stop = effect(() => {
    const id = ctx.store.activeId.get();
    tab = id !== undefined && ctx.store.paused.get().has(id) ? id : undefined;
    host.hidden = tab === undefined;
  });

  return () => {
    stop();
    host.hidden = true;
    host.replaceChildren();
  };
}
