import type { Signal } from "../../../../ui/src/core/signal";
import "../../css/devtools-dock.css";
import { dockStrings as S } from "../../strings/devtools-dock";
import type { DevtoolsCtx } from "../types";

// `BROWSER_DEVTOOLS_ASSET_PREFIX` of the contract, which web code imports for types only.
const PREFIX = "/api/browser/devtools/";

/** The path and query of `url` when it is a same-origin path under the asset prefix. */
function frontendPath(url: string): string | undefined {
  if (!url.startsWith(PREFIX)) return undefined;
  const u = new URL(url, location.origin);
  return u.origin === location.origin && u.pathname.startsWith(PREFIX) ? u.pathname + u.search : undefined;
}

function message(warn: boolean, ...children: (Node | string)[]): HTMLElement {
  const box = document.createElement("div");
  box.className = "nc-devtools-msg";
  if (warn) box.dataset.tone = "warn";
  box.append(...children);
  return box;
}

/** The Chromium frontend iframe of Elements or Sources (`devtools.ticket`). Spec: browser.md L319. Mock: browser-devtools.js L64-74. */
export function mountFrontend(el: HTMLElement, dt: DevtoolsCtx, visible: Signal<boolean>, panel: "elements" | "sources"): () => void {
  const { store, call } = dt.browser;
  /** The tab whose frontend is loading, loaded or failed. */
  let shown: string | undefined;
  let seq = 0;

  const clear = (): void => {
    seq++;
    shown = undefined;
    el.replaceChildren();
  };

  const fail = (tab: string, text: string): void => {
    const span = document.createElement("span");
    span.textContent = text;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "nc-btn";
    retry.dataset.size = "sm";
    retry.textContent = S.retry;
    retry.addEventListener("click", () => void load(tab));
    el.replaceChildren(message(true, span, retry));
  };

  const load = async (tab: string): Promise<void> => {
    clear();
    shown = tab;
    const mine = seq;
    const spin = document.createElement("span");
    spin.className = "nc-spin";
    spin.dataset.size = "sm";
    const loading = message(false, spin, S.loading);
    el.append(loading);
    try {
      // A ticket works once, so every load asks for its own.
      const reply = await call("devtools.ticket", { tab });
      if (mine !== seq) return;
      const path = frontendPath(reply.url);
      if (path === undefined) throw new Error(S.badAddress);
      const frame = document.createElement("iframe");
      frame.className = "br-dt-frame";
      frame.title = S[panel];
      frame.hidden = true;
      frame.addEventListener("load", () => {
        if (mine !== seq) return;
        // The asset server answers its refusals as plain text, which still "loads".
        const doc = frame.contentDocument;
        if (doc?.contentType === "text/plain") return fail(tab, doc.body?.textContent?.trim() || S.frontendFailed);
        loading.remove();
        frame.hidden = false;
      });
      frame.addEventListener("error", () => {
        if (mine === seq) fail(tab, S.frontendFailed);
      });
      frame.setAttribute("src", path);
      el.append(frame);
    } catch (e) {
      if (mine === seq) fail(tab, e instanceof Error && e.message ? e.message : S.frontendFailed);
    }
  };

  const update = (): void => {
    const tab = store.activeId.get();
    if (shown !== undefined && shown !== tab) clear();
    if (visible.get() && tab !== undefined && shown !== tab) void load(tab);
  };

  const offs = [store.activeId.subscribe(update), visible.subscribe(update)];
  update();

  return () => {
    for (const off of offs) off();
    clear();
  };
}
