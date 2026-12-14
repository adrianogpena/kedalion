/** The `explorer.*` commands and `palette.quickOpen`, with their default keys (explorer.md "Keys and commands"). */
import { registerCommand } from "../../../ui/src/core/registry";
import type { KeyCommand } from "../../../ui/src/keys/bindings";
import { baseName } from "../actions/paths";
import { focusPathBar } from "../nav";
import { TERMINAL_COMMANDS } from "../terminal/keys";
import { activeTab } from "../model/layout";
import { type Association, kindOf, languageFor } from "../model/kinds";
import type { Panes } from "../panes";
import type { Sidebar } from "../sidebar";
import { hostStrings as S } from "../strings/host";
import { textStrings } from "../strings/text";
import type { ExplorerState, Route } from "../types";
import { currentRichEditor, type HostTabView } from "./kinds";

export interface CommandTarget {
  state: ExplorerState;
  panes: Panes;
  sidebar: Sidebar;
  /** The view's root element. */
  root: HTMLElement;
  search(project?: string): void;
  quickOpen(): void;
  isExternal: (ref: { project: string; path: string }) => boolean;
  setSetting(key: string, value: unknown): void;
}

export const MARKDOWN_KEYS: Record<keyof typeof S.markdown, string[]> = {
  toggleSource: ["Ctrl+Shift+V"],
  // The sidebar has Ctrl+B; the editor's own Ctrl+B still bolds while typing.
  bold: [],
  italic: ["Ctrl+I"],
  strike: ["Ctrl+Shift+X"],
  paragraph: ["Ctrl+Alt+0"],
  h1: ["Ctrl+Alt+1"],
  h2: ["Ctrl+Alt+2"],
  h3: ["Ctrl+Alt+3"],
  bulletList: ["Ctrl+Shift+8"],
  numberedList: ["Ctrl+Shift+7"],
  toggleTask: ["Ctrl+Shift+9"],
  insertLink: ["Ctrl+Alt+K"],
  insertCodeBlock: ["Ctrl+Alt+C"],
  insertTable: ["Ctrl+Alt+T"],
  tableActions: ["Ctrl+Alt+Shift+T"],
  addTableRow: [],
  addTableColumn: [],
  insertMermaid: ["Ctrl+Alt+M"],
  goToHeading: ["Ctrl+Shift+O"],
  insertFileLink: ["Ctrl+Alt+L"],
  exportHtml: [],
  zoomIn: ["Ctrl+Alt+="],
  zoomOut: ["Ctrl+Alt+-"],
  zoomReset: [],
  zoomFit: [],
};

function fileName(route: Route): string | undefined {
  if (route.kind === "file") return baseName(route.path);
  return route.kind === "untitled" ? `untitled.${route.lang}` : undefined;
}

/** Registers the commands while the view is mounted; `get` is undefined until it is ready. Returns the cleanup. */
export function registerExplorerCommands(get: () => CommandTarget | undefined): () => void {
  const offs: Array<() => void> = [];
  type Extra = Partial<Pick<KeyCommand, "inInput" | "when" | "focus">>;
  const add = (id: string, title: string, keys: string[], run: (t: CommandTarget) => unknown, extra: Extra = {}): void => {
    offs.push(
      registerCommand({
        id,
        title,
        scope: "explorer",
        keys,
        ...extra,
        run: () => {
          const t = get();
          return t ? run(t) : undefined;
        },
      } as KeyCommand),
    );
  };
  const explorer = (id: string, title: string, keys: string[], run: (t: CommandTarget) => unknown, extra?: Extra) =>
    add(`explorer.${id}`, title, keys, run, extra);

  const view = (t: CommandTarget) => t.panes.active() as HostTabView | undefined;
  const tabId = (t: CommandTarget) => activeTab(t.state.workspace.layout.get()).id;
  const associations = (t: CommandTarget) => t.state.deps.setting<Association[] | undefined>("explorer.fileAssociations");
  /** Keeps the keys of a file type free in other tabs. */
  const forFile = (test: (name: string, t: CommandTarget) => boolean): Extra => ({
    inInput: true,
    when: () => {
      const t = get();
      const name = t && fileName(activeTab(t.state.workspace.layout.get()).route);
      return !!name && test(name, t!);
    },
  });
  const inMarkdown = forFile((name, t) => kindOf(name, associations(t)) === "markdown");
  const inSql = forFile((name, t) => languageFor(name, associations(t)) === "sql");

  explorer("tab.new", S.cmdNewTab, ["Ctrl+T"], (t) => t.panes.newTab());
  explorer("tab.close", S.cmdCloseTab, ["Ctrl+W"], (t) => t.panes.close());
  explorer("tab.next", S.cmdNextTab, ["Ctrl+Tab"], (t) => t.panes.cycle(1));
  explorer("tab.prev", S.cmdPrevTab, ["Ctrl+Shift+Tab"], (t) => t.panes.cycle(-1));
  for (let n = 1; n <= 9; n++) explorer(`tab.select${n}`, S.cmdSelectTab(n), [`Alt+${n}`], (t) => t.panes.select(n - 1));
  explorer("tab.saveAll", S.cmdSaveAll, ["Ctrl+K S"], (t) => t.state.workspace.saveAll());
  explorer("pane.maximize", S.cmdMaximize, ["Ctrl+K Ctrl+M"], (t) => t.panes.maximize());

  explorer("toggleSidebar", S.cmdSidebar, ["Ctrl+B"], (t) => t.sidebar.toggle(), { inInput: false });
  explorer(
    "find",
    S.cmdFind,
    ["Ctrl+F"],
    (t) => {
      const editor = t.root.ownerDocument.activeElement?.closest(".ex-side") ? undefined : view(t)?.editor?.();
      if (editor) editor.openSearch();
      else if (t.root.ownerDocument.activeElement?.closest(".ex-side") || !view(t)?.find?.()) t.sidebar.openFind();
    },
    { inInput: true },
  );
  explorer("search", S.cmdSearch, ["Ctrl+Shift+F"], (t) => t.search(t.sidebar.focused()?.project?.id), { inInput: true });
  explorer("revealInTree", S.cmdReveal, ["Ctrl+K Ctrl+E"], (t) => {
    const route = t.state.workspace.activeRoute();
    if (route?.kind === "file") return t.sidebar.reveal({ project: route.project, path: route.path }, { focus: true });
  });
  explorer("collapseAll", S.cmdCollapseAll, ["Ctrl+K Ctrl+Shift+0"], (t) => t.sidebar.collapseAll());
  explorer(
    "breadcrumbs",
    S.cmdBreadcrumbs,
    ["Ctrl+Shift+.", "Ctrl+Shift+>"],
    (t) => t.setSetting("explorer.breadcrumbs", t.state.deps.setting<boolean | undefined>("explorer.breadcrumbs") === false),
    { inInput: true },
  );
  explorer("focusBreadcrumbs", S.cmdFocusBreadcrumbs, [], (t) => focusPathBar(t.root));
  add("palette.quickOpen", S.cmdQuickOpen, ["Ctrl+P"], (t) => t.quickOpen(), { inInput: true });

  explorer(
    "file.save",
    S.cmdSave,
    ["Ctrl+S"],
    (t) => {
      const buffer = t.state.buffers.of(tabId(t));
      if (!buffer) return;
      const ref = buffer.ref.get();
      if (buffer.meta.get()?.truncated || (ref && t.isExternal(ref))) return t.state.deps.notify.notice(textStrings.isReadOnly);
      return buffer.save();
    },
    { inInput: true },
  );
  explorer(
    "file.wrap",
    S.cmdWrap,
    ["Alt+Z"],
    (t) => t.setSetting("editor.wordWrap", t.state.deps.setting<boolean | undefined>("editor.wordWrap") === false),
    { inInput: true },
  );

  const sql = (id: string, title: string, keys: string[]) => explorer(id, title, keys, (t) => view(t)?.command?.(id), inSql);
  sql("sql.problems", S.cmdSqlProblems, ["Ctrl+Shift+M"]);
  sql("sql.format", S.cmdSqlFormat, ["Alt+Shift+F"]);
  sql("sql.view", S.cmdSqlView, []);
  sql("sql.merge", S.cmdSqlMerge, []);

  // In a focused terminal xterm handles the keys itself; these are for rebinding and the palette.
  const inTerminal: Extra = { focus: "terminal", when: () => !!get() && activeTab(get()!.state.workspace.layout.get()).route.kind === "terminal" };
  for (const [id, { title, keys }] of Object.entries(TERMINAL_COMMANDS)) add(id, title, [...keys], (t) => view(t)?.command?.(id), inTerminal);

  for (const [id, keys] of Object.entries(MARKDOWN_KEYS)) {
    // All but the toggle, zoom and export are the rich editor's: without one they stay off.
    const extra = /^(toggleSource|exportHtml|zoom)/.test(id) ? inMarkdown : { ...inMarkdown, when: () => !!currentRichEditor() && inMarkdown.when!() };
    explorer(`markdown.${id}`, S.markdown[id as keyof typeof S.markdown], keys, (t) => view(t)?.command?.(`markdown.${id}`), extra);
  }

  return () => {
    for (const off of offs) off();
  };
}
