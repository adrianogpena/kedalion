/** `explorer_layout`: save, restore and the assembly of the whole state (explorer.md L181-185, L343-351). */
import type { ExplorerState, Layout, Route, StateDeps } from "../types";
import type { UiStateIo } from "./ui";
import { notImplemented } from "../skeleton";

/** The stored form: no history, no dirty flag, no untitled text. */
export function storedLayout(_layout: Layout<Route>): Record<string, unknown> {
  return notImplemented("g16");
}
/** Null when nothing valid is left. */
export function parseLayout(_json: unknown, _known: ReadonlySet<string>): Layout<Route> | null {
  return notImplemented("g16");
}
export function createExplorerState(_deps: StateDeps, _io: UiStateIo): ExplorerState {
  return notImplemented("g16");
}
