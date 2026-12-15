import { effect } from "../../../ui/src/core/signal";
import type { BrowserCtx } from "../ctx";
import { browserOverlaysStrings as S } from "@kedalion/strings";

function text(cls: string, value: string): HTMLElement {
  const p = document.createElement("p");
  p.className = cls;
  p.textContent = value;
  return p;
}

/** Starting, failed (server text, Retry) and no-browser-found states; hidden while the browser runs. */
export function mountStage(ctx: BrowserCtx, host: HTMLElement): () => void {
  let key = "";

  const retry = (): void => {
    void ctx.call("tabs.list", {}).catch(() => undefined);
    ctx.stream.reconnect();
    void ctx.store.refreshStatus();
  };

  const stop = effect(() => {
    const status = ctx.store.status.get();
    const state = status?.state;
    if (state === "running") {
      host.hidden = true;
      host.replaceChildren();
      key = "";
      return;
    }
    const next = state === "failed" ? `failed:${status?.error ?? ""}` : "starting";
    host.hidden = false;
    if (next === key) return;
    key = next;
    host.replaceChildren();
    if (state === "failed") {
      const message = status?.error || S.startFailed;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "nc-btn";
      button.dataset.retry = "";
      button.textContent = S.retry;
      button.addEventListener("click", retry);
      host.dataset.k = "failed";
      host.append(text("br-stage-text", message));
      if (message.includes(S.noBrowserMatch)) host.append(text("br-stage-text br-stage-hint", S.noBrowserHint));
      host.append(button);
    } else {
      const spin = document.createElement("span");
      spin.className = "nc-spin";
      spin.setAttribute("aria-hidden", "true");
      host.dataset.k = "starting";
      host.setAttribute("role", "status");
      host.append(spin, text("br-stage-text", S.starting));
    }
  });

  return () => {
    stop();
    host.hidden = true;
    host.replaceChildren();
  };
}
