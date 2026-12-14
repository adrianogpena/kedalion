/** What a `curl` editor gets: flag and method colours, a fold per command, variable marks, hover and completion, the run keys. */
import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { codeFolding, foldGutter, foldKeymap, foldService } from "@codemirror/language";
import { EditorState, type Extension, Prec, RangeSetBuilder, StateEffect } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, hoverTooltip, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { curlCommands } from "../../../lex/src/http/curl-file";
import { registerLanguageExtensions } from "../../../editor/src/language-extensions";
import type { CurlEnvVar } from "./client";
import { references, variableInfo, variableOptions } from "./variables";

const FLAG = /(^|\s)(--?[A-Za-z][\w.-]*)(?=[\s=]|$)/g;
const LEADING = /^\s*(?:\$\s+)?(?:curl(?:\.exe)?\b|--?[A-Za-z])/;
const flagMark = Decoration.mark({ class: "cm-curl-flag" });
const methodMark = Decoration.mark({ class: "cm-curl-method" });
const varsChanged = StateEffect.define<null>();

export interface CurlEditorHost {
  vars(): readonly CurlEnvVar[];
  /** The view of a tab appeared, or (undefined) went away. */
  attach(tabId: string, view: EditorView | undefined): void;
  /** The text or the selection changed. */
  moved(tabId: string, textChanged: boolean): void;
  run(tabId: string, all: boolean): void;
}

function decorate(view: EditorView, vars: readonly CurlEnvVar[]): DecorationSet {
  const marks: { from: number; to: number; mark: Decoration }[] = [];
  let last = -1;
  for (const { from, to } of view.visibleRanges) {
    let pos = Math.max(from, last + 1);
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      pos = line.to + 1;
      last = line.to;
      for (const ref of references(line.text)) {
        const defined = variableInfo(ref.name, vars).defined;
        marks.push({ from: line.from + ref.from, to: line.from + ref.to, mark: Decoration.mark({ class: defined ? "cm-curl-var" : "cm-curl-var cm-curl-undefined" }) });
      }
      if (!LEADING.test(line.text)) continue;
      for (const m of line.text.matchAll(FLAG)) {
        const start = line.from + m.index + m[1]!.length;
        marks.push({ from: start, to: start + m[2]!.length, mark: flagMark });
      }
      const method = /(?:-X|--request)\s+(['"]?)([A-Z]+)\1/.exec(line.text);
      if (method) {
        const start = line.from + method.index + method[0].length - method[2]!.length - method[1]!.length;
        marks.push({ from: start, to: start + method[2]!.length, mark: methodMark });
      }
    }
  }
  const builder = new RangeSetBuilder<Decoration>();
  for (const m of marks.sort((a, b) => a.from - b.from || a.to - b.to)) builder.add(m.from, m.to, m.mark);
  return builder.finish();
}

/** The command list is cached per document. */
function folding(): Extension {
  let cachedDoc: unknown;
  let cached: { from: number; to: number }[] = [];
  const service = foldService.of((state, lineStart) => {
    if (cachedDoc !== state.doc) {
      cachedDoc = state.doc;
      cached = curlCommands(state.doc.toString());
    }
    const command = cached.find((c) => c.from === lineStart);
    if (!command) return null;
    const first = state.doc.lineAt(command.from);
    return command.to > first.to ? { from: first.to, to: command.to } : null;
  });
  return [service, codeFolding(), foldGutter(), keymap.of(foldKeymap)];
}

export function completeVariable(vars: readonly CurlEnvVar[], context: CompletionContext): CompletionResult | null {
  const match = context.matchBefore(/\{\{\s*\$?[\w.-]*/);
  if (!match) return null;
  const partial = match.text.slice(2).trimStart();
  return {
    from: context.pos - partial.length,
    options: variableOptions(partial, vars).map((o) => ({ label: o.label, detail: o.detail, apply: `${o.label}}}` })),
    filter: false,
  };
}

let off: (() => void) | undefined;

/** Adds the curl extensions to every `curl` editor; a new call replaces the last one. */
export function registerCurlEditor(host: CurlEditorHost): () => void {
  off?.();
  return (off = registerLanguageExtensions("curl", (ctx) => {
    const tabId = String(ctx.tabId);
    const plugin = ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        constructor(readonly view: EditorView) {
          this.decorations = decorate(view, host.vars());
          host.attach(tabId, view);
        }
        update(u: ViewUpdate) {
          if (u.docChanged || u.viewportChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(varsChanged)))) {
            this.decorations = decorate(u.view, host.vars());
          }
          if (u.docChanged || u.selectionSet) host.moved(tabId, u.docChanged);
        }
        destroy() {
          host.attach(tabId, undefined);
        }
      },
      { decorations: (p) => p.decorations },
    );
    const hover = hoverTooltip((view, pos) => {
      const line = view.state.doc.lineAt(pos);
      const ref = references(line.text).find((r) => line.from + r.from <= pos && pos <= line.from + r.to);
      if (!ref) return null;
      return {
        pos: line.from + ref.from,
        end: line.from + ref.to,
        create: () => {
          const dom = view.dom.ownerDocument.createElement("div");
          dom.className = "ex-curl-tip";
          dom.textContent = variableInfo(ref.name, host.vars()).title;
          return { dom };
        },
      };
    });
    const source = (context: CompletionContext) => completeVariable(host.vars(), context);
    const data = [{ autocomplete: source }];
    const run = (all: boolean) => () => {
      host.run(tabId, all);
      return true;
    };
    return [
      plugin,
      folding(),
      hover,
      EditorState.languageData.of(() => data),
      Prec.high(
        keymap.of([
          { key: "Mod-Enter", preventDefault: true, run: run(false) },
          { key: "Mod-Shift-Enter", preventDefault: true, run: run(true) },
        ]),
      ),
    ];
  }));
}

/** Redraws the variable marks after the environment changed. */
export const refreshVariables = (view: EditorView): void => view.dispatch({ effects: varsChanged.of(null) });
