/** `kedalion.explorer.ui` (explorer.md L64). */
import type { UiState } from "../types";
import { notImplemented } from "../skeleton";

export interface UiStateIo {
  load(key: string): Promise<unknown>;
  save(key: string, value: unknown): void;
  flush(): Promise<void>;
}
export function createUiState(_io: UiStateIo): UiState {
  return notImplemented("g12");
}
