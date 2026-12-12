import { showPageDialog } from "@kedalion/nocturne/browser-viewport-frame.js";
import { effect } from "../../../ui/src/core/signal";
import type { BrowserCtx, ViewportHandle } from "../ctx";
import type { DialogMsg } from "../state/store";

const KINDS = new Set(["alert", "confirm", "prompt", "beforeunload"]);

/** The JS dialog of the active tab, over the page; a background tab's dialog waits until its tab is active. */
export function mountDialogs(vp: ViewportHandle, ctx: BrowserCtx, host: HTMLElement): () => void {
  let shown: DialogMsg | undefined;

  const hide = (): void => {
    shown = undefined;
    host.hidden = true;
    host.replaceChildren();
    host.onclick = null;
    host.onkeydown = null;
    vp.frame.inert = false;
  };

  const stop = effect(() => {
    const id = ctx.store.activeId.get();
    const msg = id === undefined ? undefined : ctx.store.dialogs.get().get(id);
    if (msg === shown) return;
    if (!msg) {
      hide();
      return;
    }
    shown = msg;
    const kind = KINDS.has(msg.kind) ? msg.kind : "alert";
    showPageDialog(host, vp.frame, { kind, message: msg.message, def: msg.defaultPrompt ?? "" }, (a: { accept: boolean; text?: string }) => {
      shown = undefined;
      ctx.store.answerDialog(msg.tab, a.accept, a.accept ? a.text : undefined);
      vp.focus();
    });
  });

  return () => {
    stop();
    hide();
  };
}
