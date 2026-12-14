/** The Explorer view package. */
export { createExplorer, type ExplorerHost, type ExplorerHostOptions } from "./host/view";
export { registerExplorerView } from "./host/register";
export { type HostTabView, registerTabKind, type TabContext, type TabKind } from "./host/kinds";
export type { ExplorerState, Route, Workspace } from "./types";
