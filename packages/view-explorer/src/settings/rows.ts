import type { RowExtra } from "../../../ui/src/settings/row-extras";
import { explorerSettingsStrings as S } from "@kedalion/strings";
import { environmentControl, readingWidthControl, type ExplorerSettingsDeps } from "./controls";

export const EXPLORER_PAGE = "explorer";
export const EDITOR_PAGE = "explorer.editor";

export const EXPLORER_KEYS = [
  "explorer.previewTabs",
  "explorer.autoReveal",
  "explorer.breadcrumbs",
  "explorer.compactFolders",
  "explorer.fileNesting",
  "explorer.nestingPatterns",
  "explorer.exclude",
  "explorer.sortOrder",
  "explorer.confirmDelete",
  "explorer.confirmDragDrop",
  "explorer.showHidden",
  "explorer.restoreTabs",
  "explorer.autoSave",
  "explorer.trimTrailingWhitespace",
  "explorer.insertFinalNewline",
  "explorer.confirmCloseDirty",
  "explorer.sidebarSide",
  "explorer.fileAssociations",
  "explorer.gitDecorations",
  "explorer.diffMode",
  "explorer.markdown.defaultMode",
  "explorer.markdown.readingWidth",
  "explorer.markdown.mermaid",
  "explorer.markdown.toc",
  "explorer.curlEnvironment",
] as const;

export const EDITOR_KEYS = [
  "editor.tabSize",
  "editor.insertSpaces",
  "editor.wordWrap",
  "editor.lineNumbers",
  "editor.highlightActiveLine",
  "editor.renderWhitespace",
  "editor.bracketMatching",
  "editor.autoCloseBrackets",
  "editor.cursorStyle",
  "editor.cursorBlink",
  "editor.fontSize",
  "editor.syntaxTheme",
] as const;

/** Row metadata of the `explorer.*` and `editor.*` settings. Sections follow the schema order, so a group stays contiguous. */
export function explorerExtras(deps: ExplorerSettingsDeps = {}): Record<string, RowExtra> {
  const D = S.desc;
  const G = S.groups;
  const row = (group: string, description: string, more: RowExtra = {}): RowExtra => ({ page: EXPLORER_PAGE, group, description, ...more });
  const tabs = (description: string, more?: RowExtra) => row(G.tabs, description, more);
  const saving = (description: string, more?: RowExtra) => row(G.saving, description, more);
  const files = (description: string, more?: RowExtra) => row(G.files, description, more);
  const diff = (description: string, more?: RowExtra) => row(G.diff, description, more);
  const editor = (description: string, more: RowExtra = {}): RowExtra => ({ page: EDITOR_PAGE, group: G.editor, description, ...more });
  return {
    "explorer.previewTabs": tabs(D.previewTabs),
    "explorer.autoReveal": tabs(D.autoReveal),
    "explorer.breadcrumbs": tabs(D.breadcrumbs),
    "explorer.compactFolders": tabs(D.compactFolders),
    "explorer.fileNesting": tabs(D.fileNesting),
    "explorer.nestingPatterns": tabs(D.nestingPatterns, { kind: "map", keyLabel: S.nestingKey, valueLabel: S.nestingValue }),
    "explorer.exclude": tabs(D.exclude, { kind: "list", placeholder: "**/node_modules" }),
    "explorer.sortOrder": tabs(D.sortOrder, { optionLabels: S.optionLabels.sortOrder }),
    "explorer.confirmDelete": tabs(D.confirmDelete),
    "explorer.confirmDragDrop": tabs(D.confirmDragDrop),
    "explorer.showHidden": tabs(D.showHidden),
    "explorer.restoreTabs": tabs(D.restoreTabs),
    "explorer.autoSave": saving(D.autoSave, { optionLabels: S.optionLabels.autoSave }),
    "explorer.trimTrailingWhitespace": saving(D.trimTrailingWhitespace),
    "explorer.insertFinalNewline": saving(D.insertFinalNewline),
    "explorer.confirmCloseDirty": saving(D.confirmCloseDirty),
    "explorer.sidebarSide": files(D.sidebarSide),
    "explorer.fileAssociations": files(D.fileAssociations, {
      kind: "records",
      columns: [
        { key: "pattern", label: S.associationPattern },
        { key: "as", label: S.associationAs },
      ],
    }),
    "explorer.gitDecorations": files(D.gitDecorations),
    "explorer.diffMode": diff(D.diffMode),
    "explorer.markdown.defaultMode": diff(D.markdownMode),
    "explorer.markdown.readingWidth": diff(D.readingWidth, { kind: "custom", custom: readingWidthControl }),
    "explorer.markdown.mermaid": diff(D.mermaid),
    "explorer.markdown.toc": diff(D.toc),
    "explorer.curlEnvironment": diff(D.curlEnvironment, { kind: "custom", custom: environmentControl(deps) }),
    "editor.tabSize": editor(D.tabSize),
    "editor.insertSpaces": editor(D.insertSpaces),
    "editor.wordWrap": editor(D.wordWrap),
    "editor.lineNumbers": editor(D.lineNumbers),
    "editor.highlightActiveLine": editor(D.highlightActiveLine),
    "editor.renderWhitespace": editor(D.renderWhitespace),
    "editor.bracketMatching": editor(D.bracketMatching),
    "editor.autoCloseBrackets": editor(D.autoCloseBrackets),
    "editor.cursorStyle": editor(D.cursorStyle),
    "editor.cursorBlink": editor(D.cursorBlink),
    "editor.fontSize": editor(D.fontSize, { step: 0.5 }),
    "editor.syntaxTheme": editor(D.syntaxTheme, { optionLabels: S.optionLabels.syntaxTheme }),
  };
}
