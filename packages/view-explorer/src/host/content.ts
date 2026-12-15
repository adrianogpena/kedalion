/** The built-in tab kinds: welcome, untitled, file (viewers, Markdown, text), compare and Show diff. */
import type { Editor } from "../../../editor/src/editor";
import { baseName } from "../actions/paths";
import { mountTerminalTab } from "../terminal/tab";
import { mountDiffTab } from "../diff";
import { type MarkdownTabView, mountMarkdownTab } from "../markdown";
import { exportMarkdownHtml } from "../markdown/export-html";
import { type Association, kindOf } from "../model/kinds";
import { mountWelcome, type Recent } from "../nav";
import { explorerMarkdownStrings as markdownStrings } from "@kedalion/strings";
import { mountTextTab, type TextTabOptions, type TextTabView } from "../text";
import type { ExplorerState, Route, Tab } from "../types";
import { mountUntitledTab } from "../untitled";
import { archiveViewer } from "../viewers/archive-view";
import { envViewer } from "../viewers/env-view";
import { type FileTabOptions, mountFileTab } from "../viewers/frame";
import { harViewer } from "../viewers/har-view";
import { htmlViewer } from "../viewers/html-view";
import { jsonViewer } from "../viewers/json-view";
import { logViewer } from "../viewers/log-view";
import { notebookViewer } from "../viewers/notebook-view";
import { pdfViewer } from "../viewers/pdf-view";
import { sqliteViewer } from "../viewers/sqlite-view";
import { tableViewer } from "../viewers/table-view";
import { currentRichEditor, type HostTabView, type TabContext, type TabKind, type TabServices, textFeatures } from "./kinds";

const VIEWERS: NonNullable<FileTabOptions["viewers"]> = {
  table: tableViewer,
  har: harViewer,
  pdf: pdfViewer,
  notebook: notebookViewer,
  log: logViewer,
  sqlite: sqliteViewer,
  json: jsonViewer,
  archive: archiveViewer,
  env: envViewer,
  html: htmlViewer,
};

/** An editor that is on screen: a preview or the rendered view hides it. */
function shownEditor(host: HTMLElement, text: TextTabView | undefined): Editor | undefined {
  return host.querySelector(".cm-editor")?.closest("[hidden]") ? undefined : text?.editor();
}

function isMarkdown(state: ExplorerState, tab: Tab<Route>): boolean {
  if (tab.route.kind !== "file") return false;
  return kindOf(baseName(tab.route.path), state.deps.setting<Association[] | undefined>("explorer.fileAssociations")) === "markdown";
}

/** The Markdown commands the view has; the rest belong to the rich editor. */
function markdownCommand({ state, tab, host }: TabContext, view: HostTabView, name: string, markdown: MarkdownTabView | undefined): void {
  const click = (selector: string) => host.querySelector<HTMLElement>(selector)?.click();
  if (name === "markdown.toggleSource") click(`input[name="ex-md-${tab.id}"]:not(:checked)`);
  else if (name === "markdown.zoomIn") click('button[data-zoom="1"]');
  else if (name === "markdown.zoomOut") click('button[data-zoom="-1"]');
  else if (name === "markdown.zoomReset") {
    const entry = view.menu?.().find((e) => e !== "sep" && e.label === markdownStrings.zoomReset);
    if (entry && entry !== "sep") entry.run();
  } else if (name === "markdown.exportHtml") {
    const buffer = state.buffers.of(tab.id);
    const ref = buffer?.ref.get();
    if (buffer && ref) void exportMarkdownHtml(state, ref, buffer.text.get());
  } else markdown?.command(name.slice("markdown.".length));
}

export function builtInKinds(services: TabServices, recent: Recent): Partial<Record<Route["kind"], TabKind>> {
  const textOptions: TextTabOptions = {
    features: textFeatures,
    setSetting: services.setSetting,
    isExternal: services.isExternal,
    compare: services.compare,
  };
  const withEditor = (view: TextTabView, host: HTMLElement): HostTabView => ({ ...view, editor: () => shownEditor(host, view) });

  return {
    terminal: (ctx) => mountTerminalTab(ctx, { reveal: services.showInTree }),
    welcome: ({ state, tab, host }) => mountWelcome(state, host, tab.id, { recent, reveal: services.showInTree, addProject: services.addProject }),
    untitled: ({ state, tab, host }) => withEditor(mountUntitledTab(state, host, tab, textOptions), host),
    diff: ({ state, tab, host }) => mountDiffTab(state, host, tab),
    changes: ({ state, tab, host }) => mountDiffTab(state, host, tab),
    file(ctx) {
      const { state, tab, host } = ctx;
      let text: TextTabView | undefined;
      let markdown: MarkdownTabView | undefined;
      const source = (t: Tab<Route>, el: HTMLElement) => (text = mountTextTab(state, el, t, textOptions));
      const view = mountFileTab(state, host, tab, {
        viewers: VIEWERS,
        source: (t, el) => (isMarkdown(state, t) ? (markdown = mountMarkdownTab(state, el, t, { source, isExternal: services.isExternal, rich: currentRichEditor() })) : source(t, el)),
      });
      const result: HostTabView = {
        ...view,
        editor: () => shownEditor(host, text),
        // The Markdown view is inside the frame, which passes its menu through.
        command: (name) => (name.startsWith("sql.") ? text?.command(name) : markdownCommand(ctx, result, name, markdown)),
        find: () => markdown?.find() ?? false,
      };
      return result;
    },
  };
}
