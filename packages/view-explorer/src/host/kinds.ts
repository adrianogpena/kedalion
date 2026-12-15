/**
 * The tab kind registry: what fills a tab, by route kind. The built-in kinds are in `content.ts`;
 * a registered kind wins over them. Terminal tabs plug in here.
 */
import type { Editor } from "../../../editor/src/editor";
import type { RichEditor } from "../markdown";
import type { TabView } from "../panes";
import type { TextFeature } from "../text/seams";
import { explorerHostStrings as S } from "@kedalion/strings";
import type { ExplorerState, FileRef, Route, Tab } from "../types";

/** A tab view as the host's commands see it. */
export interface HostTabView extends TabView {
  /** The text editor of the tab, for Find. */
  editor?(): Editor | undefined;
  /** A command without its `explorer.` prefix, e.g. `markdown.italic` or `sql.format`. */
  command?(name: string): void;
  /** A find of the tab's own when there is no text editor; false when it has none on screen. */
  find?(): boolean;
}

export interface TabContext {
  state: ExplorerState;
  tab: Tab<Route>;
  /** In the document, with a bounded height. */
  host: HTMLElement;
}

export type TabKind = (ctx: TabContext) => HostTabView;

const registered = new Map<Route["kind"], TabKind>();

/** Returns the unregister, which brings back what was there before. */
export function registerTabKind(kind: Route["kind"], mount: TabKind): () => void {
  const before = registered.get(kind);
  registered.set(kind, mount);
  return () => {
    if (registered.get(kind) !== mount) return;
    if (before) registered.set(kind, before);
    else registered.delete(kind);
  };
}

/** Read by every text tab; a feature registered later shows in the tabs mounted after it. */
export const textFeatures: TextFeature[] = [];

export function registerTextFeature(feature: TextFeature): () => void {
  textFeatures.push(feature);
  return () => {
    const at = textFeatures.indexOf(feature);
    if (at >= 0) textFeatures.splice(at, 1);
  };
}

let richEditor: RichEditor | undefined;

export const currentRichEditor = (): RichEditor | undefined => richEditor;

/** The rich mode of the Markdown tabs mounted from now on. */
export function registerRichEditor(editor: RichEditor): () => void {
  richEditor = editor;
  return () => {
    if (richEditor === editor) richEditor = undefined;
  };
}

export function mountKind(ctx: TabContext, builtIn: Partial<Record<Route["kind"], TabKind>>): HostTabView {
  const mount = registered.get(ctx.tab.route.kind) ?? builtIn[ctx.tab.route.kind];
  if (mount) return mount(ctx);
  const text = ctx.host.ownerDocument.createElement("p");
  text.className = "ex-center";
  text.textContent = S.noKind;
  ctx.host.append(text);
  return { destroy: () => text.remove() };
}

/** What the built-in kinds take from the mounted view. */
export interface TabServices {
  setSetting(key: string, value: unknown): void;
  isExternal(ref: FileRef): boolean;
  compare(ref: FileRef, draft: string): void;
  showInTree(ref: FileRef): void;
  addProject(): void;
}
