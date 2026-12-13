import type { Signal } from "../../../../ui/src/core/signal";
import { notImplemented } from "../../skeleton";
import type { DevtoolsCtx } from "../types";

/** The Chromium frontend iframe of Elements or Sources (`devtools.ticket`). Spec: browser.md L319. Mock: browser-devtools.js L64-74. */
export function mountFrontend(_el: HTMLElement, _dt: DevtoolsCtx, _visible: Signal<boolean>, _panel: "elements" | "sources"): () => void {
  return notImplemented("g4");
}
