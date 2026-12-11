import { syntaxTree } from "@codemirror/language";
import { type Extension, RangeSetBuilder } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { BRACKET_COLORS } from "./theme";

/** Documents longer than this get no bracket colouring. */
export const BRACKET_SCAN_LIMIT = 300_000;

const SKIP = /string|comment|quoted|regexp|template/i;
const OPEN = "([{";
const CLOSE = ")]}";
const depthMarks = BRACKET_COLORS.map((_, i) => Decoration.mark({ class: `cm-bd${i}` }));
const errorMark = Decoration.mark({ class: "cm-bd-err" });

function bracketDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  if (state.doc.length > BRACKET_SCAN_LIMIT) return Decoration.none;
  const { from: visibleFrom, to: visibleTo } = view.viewport;
  const text = state.doc.sliceString(0, visibleTo);
  const tree = syntaxTree(state);
  const stack: number[] = [];
  const builder = new RangeSetBuilder<Decoration>();
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    const open = OPEN.indexOf(ch);
    const close = open < 0 ? CLOSE.indexOf(ch) : -1;
    if (open < 0 && close < 0) continue;
    if (SKIP.test(tree.resolveInner(i, 1).name)) continue;
    if (open >= 0) {
      if (i >= visibleFrom) builder.add(i, i + 1, depthMarks[stack.length % depthMarks.length] as Decoration);
      stack.push(open);
    } else if (stack.length && stack[stack.length - 1] === close) {
      stack.pop();
      if (i >= visibleFrom) builder.add(i, i + 1, depthMarks[stack.length % depthMarks.length] as Decoration);
    } else if (i >= visibleFrom) {
      builder.add(i, i + 1, errorMark);
    }
  }
  return builder.finish();
}

/** `( ) [ ] { }` coloured by nesting depth (3 colours cycling); a closer without an opener is an error. Strings and comments do not count. */
export function bracketDepth(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = bracketDecorations(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = bracketDecorations(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );
}

const guideMark = Decoration.mark({ class: "cm-indent-guide" });

function guideDecorations(view: EditorView): DecorationSet {
  const unit = Math.max(1, view.state.tabSize);
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      const lead = /^ */.exec(line.text)?.[0].length ?? 0;
      for (let k = 0; (k + 1) * unit <= lead; k++) builder.add(line.from + k * unit, line.from + (k + 1) * unit, guideMark);
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

/** One vertical guide per indent unit in a line's leading spaces. */
export function indentGuides(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = guideDecorations(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = guideDecorations(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );
}

const swatchClasses = new Set<string>();
let swatchSheet: CSSStyleSheet | undefined;

// The rules are inserted through CSSOM, which a strict CSP allows (an inline style attribute is not).
function swatchClass(hex: string): string {
  const key = hex.slice(1).toLowerCase();
  const cls = `cm-swatch-${key}`;
  if (swatchClasses.has(cls)) return cls;
  swatchClasses.add(cls);
  try {
    if (!swatchSheet) {
      swatchSheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, swatchSheet];
    }
    swatchSheet.insertRule(`.${cls}{text-decoration:underline;text-decoration-color:#${key};text-decoration-thickness:2px;text-underline-offset:3px}`);
  } catch {
    // No constructable stylesheets: the colour stays plain.
  }
  return cls;
}

const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/g;

function swatchDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    for (const m of text.matchAll(HEX)) {
      const at = from + (m.index ?? 0);
      builder.add(at, at + m[0].length, Decoration.mark({ class: swatchClass(m[0]) }));
    }
  }
  return builder.finish();
}

/** A hex colour is underlined in its own colour; no layout change. */
export function colorSwatches(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = swatchDecorations(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = swatchDecorations(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );
}
