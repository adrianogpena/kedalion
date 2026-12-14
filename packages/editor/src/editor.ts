import { autocompletion, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { indentOnInput } from "@codemirror/language";
import { closeSearchPanel, highlightSelectionMatches, getSearchQuery, openSearchPanel, searchKeymap, SearchQuery, setSearchQuery } from "@codemirror/search";
import { Annotation, Compartment, EditorSelection, EditorState, type Extension, Prec, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { bracketDepth, colorSwatches, indentGuides } from "./decorations";
import { languageExtensions, onLanguageExtensionsChange } from "./language-extensions";
import { BRACKET_LANGUAGES, type LanguageId, loadLanguage, resolveLanguage } from "./languages";
import { type EditorOptions, optionsExtension, resolveOptions } from "./options";
import { searchExtension } from "./search-panel";
import { themeExtension } from "./theme";

export interface EditorCursor {
  /** 1-based, of the main selection's head. */
  line: number;
  col: number;
  /** Selected characters over all ranges. */
  selected: number;
  selections: number;
}

/** Scroll position and selection, JSON-safe. */
export interface EditorScrollState {
  top: number;
  left: number;
  ranges: [anchor: number, head: number][];
  main: number;
}

export interface EditorConfig {
  value: string;
  /** A language id or alias; anything else is plain text. */
  language?: string;
  readOnly?: boolean;
  options?: Partial<EditorOptions>;
  onChange?(value: string): void;
  onSave?(value: string): void;
  extensions?: Extension[];
  /** Handed to the factories of `registerLanguageExtensions`. */
  context?: Record<string, unknown>;
  /** Called at start, then on selection and text changes, once per frame at most. */
  onCursor?(cursor: EditorCursor): void;
}

export interface Editor {
  getValue(): string;
  /** Replaces the text from outside: no `onChange`, not undoable. */
  setValue(value: string): void;
  setOptions(options: Partial<EditorOptions>): void;
  setLanguage(language: string | undefined): void;
  setReadOnly(readOnly: boolean): void;
  setExtensions(list: Extension[]): void;
  /** Opens the search panel, or focuses it; `text` replaces the searched text. */
  openSearch(text?: string): void;
  closeSearch(): void;
  scrollState(): EditorScrollState;
  restoreScroll(state: EditorScrollState): void;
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
    extensions: new Compartment(),
    registered: new Compartment(),
  };
  const registeredFor = () => languageExtensions(languageId, config.context ?? {});
  let cursorFrame = 0;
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
        searchExtension(),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
        compartments.language.of([]),
        compartments.decorations.of(decorationsFor()),
        compartments.readOnly.of(EditorState.readOnly.of(config.readOnly ?? false)),
        themeExtension,
        compartments.registered.of(registeredFor()),
        compartments.extensions.of(config.extensions ?? []),
        EditorView.updateListener.of((u) => {
          if (config.onCursor && (u.docChanged || u.selectionSet)) queueCursor();
          if (!u.docChanged || u.transactions.some((tr) => tr.annotation(external))) return;
          config.onChange?.(u.state.doc.toString());
        }),
      ],
    }),
  });

  const emitCursor = () => {
    const { doc, selection } = view.state;
    const line = doc.lineAt(selection.main.head);
    config.onCursor?.({
      line: line.number,
      col: selection.main.head - line.from + 1,
      selected: selection.ranges.reduce((n, r) => n + r.to - r.from, 0),
      selections: selection.ranges.length,
    });
  };
  function queueCursor() {
    cursorFrame ||= requestAnimationFrame(() => {
      cursorFrame = 0;
      emitCursor();
    });
  }
  emitCursor();

  const applyRegistered = () => view.dispatch({ effects: compartments.registered.reconfigure(registeredFor()) });
  const offRegistry = onLanguageExtensionsChange(applyRegistered);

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
      applyRegistered();
      applyLanguage();
    },
    setReadOnly(readOnly) {
      view.dispatch({ effects: compartments.readOnly.reconfigure(EditorState.readOnly.of(readOnly)) });
    },
    setExtensions(list) {
      view.dispatch({ effects: compartments.extensions.reconfigure(list) });
    },
    openSearch(text) {
      openSearchPanel(view);
      if (text === undefined) return;
      const { caseSensitive, regexp, wholeWord, replace, literal } = getSearchQuery(view.state);
      view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: text, caseSensitive, regexp, wholeWord, replace, literal })) });
    },
    closeSearch() {
      closeSearchPanel(view);
    },
    scrollState() {
      const { ranges, mainIndex } = view.state.selection;
      return { top: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft, ranges: ranges.map((r) => [r.anchor, r.head]), main: mainIndex };
    },
    restoreScroll({ top, left, ranges, main }) {
      const clamp = (pos: number) => Math.max(0, Math.min(pos, view.state.doc.length));
      if (ranges.length) {
        const list = ranges.map(([anchor, head]) => EditorSelection.range(clamp(anchor), clamp(head)));
        view.dispatch({ selection: EditorSelection.create(list, Math.max(0, Math.min(main, list.length - 1))) });
      }
      const scroll = () => {
        view.scrollDOM.scrollTop = top;
        view.scrollDOM.scrollLeft = left;
      };
      scroll();
      // Line heights of a just created editor are not measured yet.
      view.requestMeasure({ read: () => null, write: scroll });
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
      offRegistry();
      if (cursorFrame) cancelAnimationFrame(cursorFrame);
      view.destroy();
    },
  };
}
