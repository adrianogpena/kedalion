import type { BrowserNetworkEntry } from "@kedalion/contract/browser";
import type { Signal } from "../../../../ui/src/core/signal";
import { notImplemented } from "../../skeleton";
import type { DevtoolsCtx } from "../types";

export interface DetailDeps {
  /** The selected request; undefined hides the detail. */
  entry: Signal<BrowserNetworkEntry | undefined>;
  /** Text of the list's body search, highlighted in the bodies; `""` when off. */
  bodySearch: Signal<string>;
  /** The close button. */
  onClose(): void;
}

/** Headers, Request, Response and Timing of one request. Spec: browser.md L322. Mock: browser-devtools.js L122-138. OLD: NetworkDetail.tsx. */
export function mountNetworkDetail(_el: HTMLElement, _dt: DevtoolsCtx, _deps: DetailDeps): () => void {
  return notImplemented("g7");
}

/** "Copy as cURL" of a list row: loads the detail, copies, and says so on the notice line. Never rejects. */
export function copyAsCurl(_dt: DevtoolsCtx, _entry: BrowserNetworkEntry): Promise<void> {
  return notImplemented("g7");
}
