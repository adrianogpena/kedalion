import { closeBrackets } from "@codemirror/autocomplete";
import { bracketMatching, indentUnit } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightWhitespace,
  lineNumbers,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";

/** The `editor.*` settings as one object. */
export interface EditorOptions {
  tabSize: number;
  insertSpaces: boolean;
  wordWrap: boolean;
  lineNumbers: boolean;
  highlightActiveLine: boolean;
  renderWhitespace: "none" | "selection" | "all";
  bracketMatching: boolean;
  autoCloseBrackets: boolean;
  cursorStyle: "line" | "block" | "underline";
  cursorBlink: boolean;
  fontSize: number;
}

export const DEFAULT_EDITOR_OPTIONS: EditorOptions = {
  tabSize: 4,
  insertSpaces: true,
  wordWrap: true,
  lineNumbers: true,
  highlightActiveLine: true,
  renderWhitespace: "none",
  bracketMatching: true,
  autoCloseBrackets: true,
  cursorStyle: "underline",
  cursorBlink: false,
  fontSize: 12.5,
};

export const CURSOR_BLINK_MS = 1200;

/** Fills in the defaults and clamps the numbers to the spec ranges. */
export function resolveOptions(options: Partial<EditorOptions> | undefined): EditorOptions {
  const o = { ...DEFAULT_EDITOR_OPTIONS, ...options };
  o.tabSize = Math.min(8, Math.max(1, Math.round(o.tabSize) || DEFAULT_EDITOR_OPTIONS.tabSize));
  o.fontSize = Math.min(32, Math.max(8, Number(o.fontSize) || DEFAULT_EDITOR_OPTIONS.fontSize));
  return o;
}

const cursorTheme = (style: "block" | "underline") =>
  EditorView.theme({
    ".cm-cursor, .cm-dropCursor": style === "block"
      ? { borderLeft: "none", backgroundColor: "var(--selection)", width: "0.6em" }
      : { borderLeft: "none", borderBottom: "2px solid var(--fg)", width: "0.6em" },
  });

const wsMark = Decoration.mark({ class: "cm-ws-mark" });

function selectionWhitespace(view: EditorView): DecorationSet {
  const ranges = [];
  for (const r of view.state.selection.ranges) {
    if (r.empty) continue;
    const text = view.state.sliceDoc(r.from, r.to);
    for (let i = 0; i < text.length; i++) if (text[i] === " " || text[i] === "\t") ranges.push(wsMark.range(r.from + i, r.from + i + 1));
  }
  return Decoration.set(ranges, true);
}

const selectionWhitespaceExt = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = selectionWhitespace(view);
    }
    update(u: ViewUpdate) {
      if (u.selectionSet || u.docChanged) this.decorations = selectionWhitespace(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

/** Maps resolved options to CodeMirror extensions; swapped whole in one compartment, so every option is live. */
export function optionsExtension(o: EditorOptions): Extension {
  return [
    EditorState.tabSize.of(o.tabSize),
    indentUnit.of(o.insertSpaces ? " ".repeat(o.tabSize) : "\t"),
    o.wordWrap ? EditorView.lineWrapping : [],
    o.lineNumbers ? lineNumbers() : [],
    o.highlightActiveLine ? [highlightActiveLine(), highlightActiveLineGutter()] : [],
    o.renderWhitespace === "all" ? highlightWhitespace() : [],
    o.renderWhitespace === "selection" ? selectionWhitespaceExt : [],
    o.bracketMatching ? bracketMatching() : [],
    o.autoCloseBrackets ? closeBrackets() : [],
    drawSelection({ cursorBlinkRate: o.cursorBlink ? CURSOR_BLINK_MS : 0 }),
    o.cursorStyle === "line" ? [] : cursorTheme(o.cursorStyle),
    EditorView.theme({ ".cm-scroller": { fontSize: `${o.fontSize}px` } }),
  ];
}
