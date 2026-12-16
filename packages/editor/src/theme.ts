import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { type Tag, tagHighlighter, tags } from "@lezer/highlight";

// Nocturne tokens only, so every theme (and a theme switch while an editor is open) works with no per-theme code.
// Each colour reads `--syn-<name>` first: the `editor.syntaxTheme` setting sets `data-syntax` on the document and
// view-explorer's host.css defines the variables per syntax theme. Without one the Nocturne token applies.

export interface TokenStyle {
  name: string;
  tags: Tag[];
  color: string;
  italic?: boolean;
  bold?: boolean;
}

export const TOKEN_STYLES: readonly TokenStyle[] = [
  { name: "keyword", tags: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.controlKeyword], color: "var(--syn-keyword, var(--d2))" },
  { name: "tag", tags: [tags.tagName], color: "var(--syn-tag, var(--d1))" },
  { name: "attribute", tags: [tags.attributeName], color: "var(--syn-attribute, var(--d1))" },
  { name: "function", tags: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.function(tags.variableName))], color: "var(--syn-function, var(--d1))" },
  { name: "property", tags: [tags.propertyName, tags.definition(tags.name)], color: "var(--syn-property, var(--d1))" },
  { name: "string", tags: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--syn-string, var(--d3))" },
  { name: "link", tags: [tags.link, tags.url], color: "var(--syn-link, var(--d3))" },
  { name: "raw", tags: [tags.monospace], color: "var(--syn-raw, var(--d3))" },
  { name: "number", tags: [tags.number, tags.integer, tags.float], color: "var(--syn-number, var(--d4))" },
  { name: "atom", tags: [tags.bool, tags.atom, tags.null, tags.constant(tags.name)], color: "var(--syn-atom, var(--d5))" },
  { name: "type", tags: [tags.typeName], color: "var(--syn-type, var(--d5))" },
  { name: "class", tags: [tags.className], color: "var(--syn-class, var(--d5))" },
  { name: "builtin", tags: [tags.standard(tags.name), tags.special(tags.variableName)], color: "var(--syn-builtin, var(--d5))" },
  { name: "comment", tags: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--syn-comment, var(--fg-faint))", italic: true },
  { name: "heading", tags: [tags.heading], color: "var(--syn-heading, var(--d1))", bold: true },
  { name: "heading1", tags: [tags.heading1], color: "var(--syn-h1, var(--syn-heading, var(--d1)))", bold: true },
  { name: "heading2", tags: [tags.heading2], color: "var(--syn-h2, var(--syn-heading, var(--d1)))", bold: true },
  { name: "heading3", tags: [tags.heading3], color: "var(--syn-h3, var(--syn-heading, var(--d1)))", bold: true },
  { name: "heading4", tags: [tags.heading4], color: "var(--syn-h4, var(--syn-heading, var(--d1)))", bold: true },
  { name: "heading5", tags: [tags.heading5], color: "var(--syn-h5, var(--syn-heading, var(--d1)))", bold: true },
  { name: "heading6", tags: [tags.heading6], color: "var(--syn-h6, var(--syn-heading, var(--d1)))", bold: true },
  { name: "invalid", tags: [tags.invalid], color: "var(--syn-invalid, var(--crit))" },
  { name: "strong", tags: [tags.strong], color: "var(--syn-strong, var(--fg))", bold: true },
  { name: "emphasis", tags: [tags.emphasis], color: "var(--syn-emphasis, var(--fg))", italic: true },
  { name: "operator", tags: [tags.operator], color: "var(--syn-operator, var(--fg-muted))" },
  { name: "punctuation", tags: [tags.punctuation], color: "var(--syn-punctuation, var(--fg-muted))" },
];

export const BRACKET_COLORS = ["var(--d1)", "var(--d4)", "var(--d2)"] as const;

export const editorTheme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--sunk)", color: "var(--fg)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { overflow: "auto", fontFamily: "var(--font-mono)", lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--fg)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--fg)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "var(--selection)" },
  ".cm-gutters": { backgroundColor: "var(--s1)", color: "var(--fg-faint)", borderRight: "1px solid var(--line)" },
  ".cm-activeLine": { backgroundColor: "var(--veil-hover)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--veil-hover)", color: "var(--fg-muted)" },
  ".cm-searchMatch": { backgroundColor: "var(--mark-bg)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--mark-bg)", outline: "1px solid var(--warn)" },
  ".cm-selectionMatch": { backgroundColor: "var(--veil-select)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--veil-press)", outline: "1px solid var(--line-strong)" },
  "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "var(--crit-soft)" },
  ".cm-placeholder": { color: "var(--fg-faint)" },
  ".cm-panels": { backgroundColor: "var(--s1)", color: "var(--fg)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--line)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--line)" },
  ".cm-panel input, .cm-panel button": { fontSize: "var(--t-xs)" },
  ".cm-panel.cm-search input, .cm-panel.cm-search button": { fontFamily: "inherit" },
  ".cm-panel.cm-search input.cm-textfield": { backgroundColor: "var(--s2)", color: "var(--fg)", border: "1px solid var(--line)", borderRadius: "4px" },
  ".cm-panel.cm-search input.cm-textfield:focus": { outline: "none", borderColor: "var(--focus)" },
  ".cm-panel.cm-search button.cm-button": { backgroundImage: "none", backgroundColor: "var(--s2)", color: "var(--fg)", border: "1px solid var(--line)", borderRadius: "4px" },
  ".cm-panel.cm-search button.cm-button:hover": { backgroundColor: "var(--veil-hover)" },
  ".cm-panel.cm-search button.cm-button:active": { backgroundImage: "none", backgroundColor: "var(--veil-press)" },
  ".cm-panel.cm-search label": { color: "var(--fg-muted)" },
  ".cm-panel.cm-search input[type=checkbox]": { accentColor: "var(--moon)" },
  ".cm-panel.cm-search button[name=close]": { backgroundColor: "transparent", border: "none", color: "var(--fg-muted)" },
  ".cm-tooltip": { backgroundColor: "var(--s3)", color: "var(--fg)", border: "1px solid var(--line-strong)" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--veil-select)", color: "var(--fg)" },
  ".cm-completionDetail": { color: "var(--fg-faint)" },
  ".cm-completionMatchedText": { color: "var(--fg)", fontWeight: "var(--w-strong)", textDecoration: "none" },
  ".cm-lintRange": { backgroundImage: "none", textDecorationLine: "underline", textDecorationStyle: "wavy", textDecorationSkipInk: "none", textUnderlineOffset: "3px" },
  ".cm-lintRange-error": { textDecorationColor: "var(--crit)" },
  ".cm-lintRange-warning": { textDecorationColor: "var(--warn)" },
  ".cm-lintRange-info, .cm-lintRange-hint": { textDecorationColor: "var(--info)" },
  ".cm-diagnostic": { padding: "4px 8px", marginLeft: "0", borderLeft: "3px solid var(--line-strong)", color: "var(--fg)", fontFamily: "var(--font-ui)", fontSize: "var(--t-xs)" },
  ".cm-diagnostic-error": { borderLeftColor: "var(--crit)" },
  ".cm-diagnostic-warning": { borderLeftColor: "var(--warn)" },
  ".cm-diagnostic-info, .cm-diagnostic-hint": { borderLeftColor: "var(--info)" },
  // Bracket depth: a strong rule, so it wins over the syntax colour of the same character.
  ".cm-bd0": { color: `${BRACKET_COLORS[0]} !important` },
  ".cm-bd1": { color: `${BRACKET_COLORS[1]} !important` },
  ".cm-bd2": { color: `${BRACKET_COLORS[2]} !important` },
  ".cm-bd-err": { color: "var(--crit) !important", textDecoration: "underline wavy var(--crit)" },
  // One guide per indent unit, drawn as a background so the text width never changes.
  ".cm-indent-guide": { backgroundImage: "linear-gradient(var(--line-strong), var(--line-strong))", backgroundSize: "1px 100%", backgroundRepeat: "no-repeat", backgroundPosition: "left top" },
  ".cm-ws-mark": { backgroundImage: "radial-gradient(circle at 50% 55%, var(--fg-faint) 12%, transparent 14%)" },
});

export const highlightStyle = HighlightStyle.define(
  TOKEN_STYLES.map((t) => ({
    tag: t.tags,
    color: t.color,
    ...(t.italic ? { fontStyle: "italic" } : {}),
    ...(t.bold ? { fontWeight: "var(--w-strong)" } : {}),
  })),
);

/** Class-based highlighter for text outside an editor (viewer, code blocks, diff rows). */
export const classHighlighter = tagHighlighter(TOKEN_STYLES.map((t) => ({ tag: t.tags, class: `ed-${t.name}` })));

/** The style of a class list produced by `classHighlighter`. */
export function tokenStyle(classes: string): TokenStyle | undefined {
  const name = classes.split(" ").find((c) => c.startsWith("ed-"))?.slice(3);
  return TOKEN_STYLES.find((t) => t.name === name);
}

/** Theme and syntax colours for every EditorView of this package. */
export const themeExtension = [editorTheme, syntaxHighlighting(highlightStyle)];
