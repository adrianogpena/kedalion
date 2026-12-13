import { notImplemented } from "../skeleton";
import type { DevtoolsState } from "./types";

export const UI_STATE_KEY = "kedalion.browser.ui";

/** The stored state cleaned (ranges clamped, unknown values replaced), or the first-use state. Never rejects. Spec: browser.md L318. */
export function loadDevtoolsState(): Promise<DevtoolsState> {
  return notImplemented("g3");
}

/** Debounced; keeps the other members of the stored value. */
export function saveDevtoolsState(_state: DevtoolsState): void {
  notImplemented("g3");
}
