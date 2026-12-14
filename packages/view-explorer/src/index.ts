/** The Explorer view package. */
export { createExplorer, type ExplorerHost, type ExplorerHostOptions } from "./host/view";
export { registerExplorerView } from "./host/register";
export { type HostTabView, registerRichEditor, registerTabKind, registerTextFeature, type TabContext, type TabKind } from "./host/kinds";
export type { RichContext, RichEditor, RichHandle } from "./markdown";
export { richEditor } from "./markdown/rich/editor";
export type { ExtensionContext, TextAction, TextContext, TextFeature, TextFeatureHandle, TextFile } from "./text/seams";
export type { ExplorerState, Route, Workspace } from "./types";
