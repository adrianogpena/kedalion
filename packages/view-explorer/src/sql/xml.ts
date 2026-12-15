/**
 * SQL in XML query files (explorer.md L308-342): one statement, combined and merge views over their own
 * SQL editor. The `.sql` feature is mounted on that editor, so Run, Steps and Problems work unchanged.
 */
import { EditorView } from "@codemirror/view";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { createEditor, type Editor } from "../../../editor/src/editor";
import { DEFAULT_EDITOR_OPTIONS, type EditorOptions } from "../../../editor/src/options";
import {
  applyCombinedXml,
  combineXmlStatements,
  mergeXmlStatements,
  parseXmlQueries,
  spliceXmlStatement,
  type XmlQueryStatement,
} from "../../../lex/src/xmlQuery";
import { effect, signal } from "../../../ui/src/core/signal";
import { explorerXmlStrings as S } from "@kedalion/strings";
import type { ExtensionContext, TextAction, TextFeature, TextFeatureHandle } from "../text/seams";
import type { ExplorerState, TextBuffer } from "../types";

interface Memory {
  sqlView: boolean;
  /** The edited statement; undefined is the combined view. */
  pick?: number;
  merge: boolean;
}

/** `sql` is the feature of `createSqlFeature`, so both share connections and transaction state. */
export function createXmlQueryFeature(state: ExplorerState, sql: TextFeature): TextFeature {
  const memories = new Map<string, Memory>();
  return {
    id: "sql-xml",
    matches: (file) => /\.xml$/i.test(file.name),
    mount(ctx) {
      const { buffer, tabId, bottom } = ctx;
      let memory = memories.get(tabId);
      if (!memory) memories.set(tabId, (memory = { sqlView: true, merge: false }));
      const view = memory;
      const doc = bottom.el.ownerDocument;
      const tabRoot = bottom.el.closest<HTMLElement>(".ex-text")!;
      const raw = tabRoot.querySelector<HTMLElement>(".ex-ed")!;
      const root = doc.createElement("div");
      root.className = "ex-xml";
      root.hidden = true;
      root.innerHTML = `<div class="ex-xml-strip" role="toolbar" aria-label="${S.statements}"></div><div class="ex-xml-ed"></div>`;
      raw.after(root);
      const strip = root.firstElementChild as HTMLElement;
      const edHost = root.lastElementChild as HTMLElement;

      /** The SQL on show, as the inner feature reads it. */
      const shown = signal("");
      const virtual = { ref: buffer.ref, text: shown } as unknown as TextBuffer;
      let editor: Editor | undefined;
      let inner: TextFeatureHandle | undefined;
      /** Statements of the draft; empty when it is no query file. */
      let statements: XmlQueryStatement[] = [];
      /** The draft the view was made from: edits are written against it, so undoing one restores its bytes. */
      let base = "";
      let written: string | undefined;
      let options: Partial<EditorOptions> = {};

      const combined = () => view.pick === undefined && statements.length > 1;
      const readOnly = () => {
        const main = raw.querySelector<HTMLElement>(".cm-editor");
        return view.merge || !!buffer.meta.get()?.truncated || !!(main && EditorView.findFromDOM(main)?.state.readOnly);
      };

      function write(value: string): void {
        const next = combined() ? applyCombinedXml(base, statements, value) : spliceXmlStatement(base, statements[view.pick ?? 0]!, value);
        written = next;
        shown.set(value);
        buffer.edit(next);
      }

      function stop(): void {
        inner?.destroy();
        inner = undefined;
        bottom.open(false);
      }

      function sync(): void {
        const text = buffer.text.get();
        statements = (buffer.status.get() === "ready" && parseXmlQueries(text)?.statements) || [];
        const on = statements.length > 0 && view.sqlView;
        root.hidden = !on;
        tabRoot.toggleAttribute("data-xml-view", on);
        if (!on) {
          stop();
          return ctx.refresh();
        }
        if (statements.length === 1) view.merge = false;
        if (view.pick !== undefined && view.pick >= statements.length) view.pick = undefined;
        base = written = text;
        const value = view.merge ? mergeXmlStatements(statements) : combined() ? combineXmlStatements(statements) : statements[view.pick ?? 0]!.sql;
        if (!editor) {
          editor = createEditor(edHost, {
            value,
            language: "sql",
            options,
            context: { tabId, buffer: virtual } satisfies ExtensionContext,
            onChange: write,
            onSave: () => void (buffer.meta.get()?.truncated || buffer.save()),
          });
        } else editor.setValue(value);
        editor.setReadOnly(readOnly());
        drawStrip();
        shown.set(value);
        inner ??= sql.mount({ tabId, buffer: virtual, editor, bottom, refresh: ctx.refresh });
        ctx.refresh();
      }

      function drawStrip(): void {
        strip.hidden = statements.length < 2;
        const chip = (pick: string, label: string, on: boolean) =>
          html`<button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-pick="${pick}" aria-pressed="${String(on)}">${label}</button>`;
        render(strip, html`${chip("all", S.all, !view.merge && view.pick === undefined)}${statements.map((s, i) => chip(String(i), s.label, !view.merge && view.pick === i))}`);
      }

      strip.addEventListener("click", (e) => {
        const pick = (e.target as Element).closest<HTMLElement>("button[data-pick]")?.dataset.pick;
        if (pick === undefined) return;
        view.pick = pick === "all" ? undefined : Number(pick);
        view.merge = false;
        sync();
      });

      const offs = [
        effect(() => {
          const next: Record<string, unknown> = {};
          for (const key of Object.keys(DEFAULT_EDITOR_OPTIONS)) {
            const value = state.deps.setting<unknown>(`editor.${key}`);
            if (value !== undefined) next[key] = value;
          }
          options = next;
          editor?.setOptions(options);
        }),
        buffer.text.subscribe((text) => void (text !== written && sync())),
        buffer.status.subscribe(sync),
        buffer.meta.subscribe(() => editor?.setReadOnly(readOnly())),
      ];
      sync();

      return {
        get controls() {
          return inner?.controls;
        },
        actions(): TextAction[] {
          if (!statements.length) return [];
          const toggle: TextAction = {
            id: "sql.view",
            label: S.sqlView,
            title: S.sqlViewHint,
            pressed: view.sqlView,
            run() {
              view.sqlView = !view.sqlView;
              sync();
            },
          };
          if (!view.sqlView) return [toggle];
          const merge: TextAction = {
            id: "sql.merge",
            label: S.merge,
            title: S.mergeHint,
            pressed: view.merge,
            disabled: statements.length < 2,
            run() {
              view.merge = !view.merge;
              sync();
            },
          };
          return [toggle, ...(inner?.actions?.() ?? []), merge];
        },
        destroy() {
          for (const off of offs) off();
          inner?.destroy();
          editor?.destroy();
          root.remove();
          tabRoot.removeAttribute("data-xml-view");
        },
      } as TextFeatureHandle;
    },
  };
}
