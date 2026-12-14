/** Lint underlines, marker colours and Format for every SQL editor (data-ui.md L65-78). */
import { type Diagnostic, linter, lintGutter } from "@codemirror/lint";
import { type Extension, Prec } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { registerLanguageExtensions } from "../../../editor/src/language-extensions";
import { formatSql } from "../../../lex/src/format";
import { DEFAULT_FORMAT_OPTIONS, type SqlFormatOptions } from "../../../lex/src/formatOptions";
import { sqlLint } from "../../../lex/src/lint";
import { sqlMarkerRanges } from "../../../lex/src/markers";
import { problemMessage } from "./problems";

type Setting = <T>(key: string) => T;

/** `data.sql.format.*`; a missing key falls back to the formatter's default. */
export function sqlFormatOptions(setting: Setting): SqlFormatOptions {
  return Object.fromEntries(Object.entries(DEFAULT_FORMAT_OPTIONS).map(([key, fallback]) => [key, setting<unknown>(`data.sql.format.${key}`) ?? fallback])) as unknown as SqlFormatOptions;
}

/** Formats the selection, else the whole text; false when the editor is read-only. */
export function formatView(view: EditorView, options: SqlFormatOptions): boolean {
  if (view.state.readOnly) return false;
  const { main } = view.state.selection;
  const from = main.empty ? 0 : main.from;
  const to = main.empty ? view.state.doc.length : main.to;
  const original = view.state.sliceDoc(from, to);
  const insert = formatSql(original, options);
  if (insert !== original) {
    view.dispatch({
      changes: { from, to, insert },
      selection: main.empty ? { anchor: Math.min(main.head, from + insert.length) } : { anchor: from, head: from + insert.length },
      userEvent: "input.format",
    });
  }
  return true;
}

export function sqlDiagnostics(text: string): Diagnostic[] {
  return sqlLint(text).map((p) => {
    const from = Math.min(p.from, text.length);
    return { from, to: Math.max(from, Math.min(p.to, text.length)), severity: p.severity, message: problemMessage(p), source: "SQL" };
  });
}

const MARKS = {
  marker: Decoration.mark({ class: "cm-sql-marker" }),
  fragment: Decoration.mark({ class: "cm-sql-fragment" }),
  param: Decoration.mark({ class: "cm-sql-param" }),
};

const markersOf = (view: EditorView): DecorationSet =>
  Decoration.set(
    sqlMarkerRanges(view.state.doc.toString()).map((r) => MARKS[r.kind].range(r.from, r.to)),
    true,
  );

const markers = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = markersOf(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged) this.decorations = markersOf(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

let off: (() => void) | undefined;

/** Adds the SQL extensions to every `sql` editor; a new call replaces the last one. */
export function registerSqlEditor(setting: Setting): () => void {
  off?.();
  const format = Prec.high(keymap.of([{ key: "Shift-Alt-f", preventDefault: true, run: (view) => formatView(view, sqlFormatOptions(setting)) }]));
  const extensions: Extension[] = [markers, linter((view) => sqlDiagnostics(view.state.doc.toString())), lintGutter(), format];
  return (off = registerLanguageExtensions("sql", () => extensions));
}
