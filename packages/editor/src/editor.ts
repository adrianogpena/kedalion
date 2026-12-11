import { autocompletion, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { indentOnInput } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorState, type Extension, Prec, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { bracketDepth, colorSwatches, indentGuides } from "./decorations";
import { BRACKET_LANGUAGES, type LanguageId, loadLanguage, resolveLanguage } from "./languages";
import { type EditorOptions, optionsExtension, resolveOptions } from "./options";
import { themeExtension } from "./theme";

export interface EditorConfig {
  value: string;
  /** A language id or alias; anything else is plain text. */
  language?: string;
  readOnly?: boolean;
  options?: Partial<EditorOptions>;
  onChange?(value: string): void;
  onSave?(value: string): void;
}

export interface Editor {
  getValue(): string;
  /** Replaces the text from outside: no `onChange`, not undoable. */
  setValue(value: string): void;
  setOptions(options: Partial<EditorOptions>): void;
  setLanguage(language: string | undefined): void;
  setReadOnly(readOnly: boolean): void;
  /** Selects the 1-based line (and column), scrolls it to the centre and focuses the editor. */
  reveal(line: number, col?: number): void;
  focus(): void;
  destroy(): void;
}

const external = Annotation.define<boolean>();

/** A CodeMirror 6 editor in `el`; every option and the language can change while it is open. */
export function createEditor(el: HTMLElement, config: EditorConfig): Editor {
  const compartments = {
    options: new Compartment(),
    language: new Compartment(),
    decorations: new Compartment(),
    readOnly: new Compartment(),
  };
  let options = resolveOptions(config.options);
  let languageId: LanguageId | undefined = resolveLanguage(config.language);
  let destroyed = false;
  let loadToken = 0;

  const decorationsFor = (): Extension => {
    const out: Extension[] = [];
    if (languageId && BRACKET_LANGUAGES.has(languageId)) out.push(bracketDepth());
    if (options.renderWhitespace !== "all") out.push(indentGuides());
    if (languageId === "css") out.push(colorSwatches());
    return out;
  };

  const view = new EditorView({
    parent: el,
    state: EditorState.create({
      doc: config.value,
      extensions: [
        Prec.highest(
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: (v) => {
                if (!config.onSave) return false;
                config.onSave(v.state.doc.toString());
                return true;
              },
            },
          ]),
        ),
        compartments.options.of(optionsExtension(options)),
        history(),
        indentOnInput(),
        autocompletion(),
        highlightSelectionMatches(),
        search({ top: true }),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
        compartments.language.of([]),
        compartments.decorations.of(decorationsFor()),
        compartments.readOnly.of(EditorState.readOnly.of(config.readOnly ?? false)),
        themeExtension,
        EditorView.updateListener.of((u) => {
          if (!u.docChanged || u.transactions.some((tr) => tr.annotation(external))) return;
          config.onChange?.(u.state.doc.toString());
        }),
      ],
    }),
  });

  const applyLanguage = () => {
    const token = ++loadToken;
    view.dispatch({ effects: compartments.decorations.reconfigure(decorationsFor()) });
    if (!languageId) {
      view.dispatch({ effects: compartments.language.reconfigure([]) });
      return;
    }
    loadLanguage(languageId)
      .then((support) => {
        if (destroyed || token !== loadToken) return;
        view.dispatch({ effects: compartments.language.reconfigure(support) });
      })
      .catch(() => undefined);
  };
  if (languageId) applyLanguage();

  return {
    getValue: () => view.state.doc.toString(),
    setValue(value) {
      if (view.state.doc.toString() === value) return;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value }, annotations: [external.of(true), Transaction.addToHistory.of(false)] });
    },
    setOptions(next) {
      options = resolveOptions({ ...options, ...next });
      view.dispatch({ effects: [compartments.options.reconfigure(optionsExtension(options)), compartments.decorations.reconfigure(decorationsFor())] });
    },
    setLanguage(language) {
      languageId = resolveLanguage(language);
      applyLanguage();
    },
    setReadOnly(readOnly) {
      view.dispatch({ effects: compartments.readOnly.reconfigure(EditorState.readOnly.of(readOnly)) });
    },
    reveal(line, col = 1) {
      const doc = view.state.doc;
      const l = doc.line(Math.max(1, Math.min(Math.round(line) || 1, doc.lines)));
      const pos = Math.min(l.to, l.from + Math.max(0, Math.round(col) - 1));
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
      view.focus();
    },
    focus: () => view.focus(),
    destroy() {
      destroyed = true;
      view.destroy();
    },
  };
}
