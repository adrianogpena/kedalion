export { createEditor, type Editor, type EditorConfig } from "./editor";
export { createViewer, type Viewer, type ViewerConfig, VIEWER_HIGHLIGHT_LIMIT } from "./viewer";
export { DEFAULT_EDITOR_OPTIONS, type EditorOptions, resolveOptions } from "./options";
export {
  fenceLanguage,
  LANGUAGE_IDS,
  LANGUAGES,
  type LanguageId,
  type LanguageInfo,
  languageLabel,
  languageOfContent,
  languageOfFile,
  loadLanguage,
  preloadFences,
  resolveLanguage,
} from "./languages";
export { appendTokens, highlightInto, highlightLines, styleToken, type Token } from "./highlight";
export { classHighlighter, editorTheme, highlightStyle, themeExtension, TOKEN_STYLES, tokenStyle } from "./theme";
export { bracketDepth, colorSwatches, indentGuides } from "./decorations";
