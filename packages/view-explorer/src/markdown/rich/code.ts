/** Code blocks (language select, copy, highlighting up to 20,000 characters) and mermaid previews. */
import { copyText } from "@kedalion/nocturne/clipboard-copy.js";
import { codeBlockSchema } from "@milkdown/preset-commonmark";
import type { Node } from "@milkdown/prose/model";
import { Plugin, PluginKey, TextSelection } from "@milkdown/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/prose/view";
import { $prose, $view } from "@milkdown/utils";
import { highlightLines, type Token } from "../../../../editor/src/highlight";
import { LANGUAGE_IDS, type LanguageId, languageLabel, resolveLanguage } from "../../../../editor/src/languages";
import { isDarkTheme, renderMermaid } from "../../../../editor/src/markdown/mermaid";
import { explorerMarkdownStrings as S } from "@kedalion/strings";

export const MAX_HIGHLIGHT = 20_000;
export const MERMAID_SAMPLE = "graph TD; A-->B";

/** The fence's language name: the first word of the info string, lower case. */
export const fenceName = (info: string | null | undefined): string => (info ?? "").trim().split(/[\s{]/)[0]!.toLowerCase();

/** The selector's value for a fence: its canonical language, or the raw name when unknown. */
export function pickerValue(info: string | null | undefined): string {
  const name = fenceName(info);
  if (!name) return "";
  return name === "mermaid" ? name : (resolveLanguage(name) ?? name);
}

export interface Range {
  from: number;
  to: number;
  cls: string;
}

/** The token lines as offsets into the text they came from. */
export function tokenRanges(lines: readonly (readonly Token[])[]): Range[] {
  const out: Range[] = [];
  let at = 0;
  for (const line of lines) {
    for (const t of line) {
      if (t.classes) out.push({ from: at, to: at + t.text.length, cls: t.classes });
      at += t.text.length;
    }
    at++;
  }
  return out;
}

const highlightKey = new PluginKey<DecorationSet>("kedalion.codeHighlight");

export const highlightPlugin = $prose(() => {
  const cache = new WeakMap<Node, Range[]>();
  let view: EditorView | undefined;
  const ranges = (node: Node): Range[] => {
    const hit = cache.get(node);
    if (hit) return hit;
    cache.set(node, []);
    const text = node.textContent;
    const name = fenceName(String(node.attrs.language ?? ""));
    if (name && text.length <= MAX_HIGHLIGHT && resolveLanguage(name)) {
      void highlightLines(text, name).then((lines) => {
        if (!lines) return;
        cache.set(node, tokenRanges(lines));
        if (view && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(highlightKey, true).setMeta("addToHistory", false));
      });
    }
    return [];
  };
  const decorate = (doc: Node): DecorationSet => {
    const decos: Decoration[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name !== "code_block") return true;
      for (const r of ranges(node)) decos.push(Decoration.inline(pos + 1 + r.from, pos + 1 + r.to, { class: r.cls }));
      return false;
    });
    return DecorationSet.create(doc, decos);
  };
  return new Plugin<DecorationSet>({
    key: highlightKey,
    state: {
      init: (_, state) => decorate(state.doc),
      apply: (tr, old) => (tr.docChanged || tr.getMeta(highlightKey) ? decorate(tr.doc) : old),
    },
    props: { decorations: (state) => highlightKey.getState(state) },
    view: (v) => {
      view = v;
      return {};
    },
  });
});

/** A language selector and Copy above a scrolling `<pre>`. */
export const codeBlockView = $view(codeBlockSchema.node, () => (initial, view, getPos) => {
  let node = initial;
  const doc = view.dom.ownerDocument;
  const dom = doc.createElement("div");
  dom.className = "ex-code";
  const bar = doc.createElement("div");
  bar.className = "ex-code-bar";
  bar.contentEditable = "false";
  const select = doc.createElement("select");
  select.className = "nc-input";
  select.setAttribute("aria-label", S.language);
  const copy = doc.createElement("button");
  copy.type = "button";
  copy.className = "nc-btn";
  copy.dataset.size = "sm";
  copy.dataset.variant = "quiet";
  copy.textContent = S.copyCode;
  copy.addEventListener("mousedown", (e) => e.preventDefault());
  copy.addEventListener("click", () => {
    void copyText(node.textContent).then((ok: boolean) => {
      if (!ok) return;
      copy.textContent = S.copied;
      setTimeout(() => (copy.textContent = S.copyCode), 1200);
    });
  });
  bar.append(select, copy);
  const pre = doc.createElement("pre");
  const code = doc.createElement("code");
  code.spellcheck = false;
  pre.append(code);
  dom.append(bar, pre);

  const fill = (): void => {
    const value = pickerValue(String(node.attrs.language ?? ""));
    const ids = ["", ...LANGUAGE_IDS, "mermaid"];
    if (!ids.includes(value)) ids.push(value);
    select.replaceChildren(
      ...ids.map((id) => {
        const option = doc.createElement("option");
        option.value = id;
        option.textContent = !id ? S.plainText : (LANGUAGE_IDS as readonly string[]).includes(id) ? languageLabel(id as LanguageId) : id;
        return option;
      }),
    );
    select.value = value;
  };
  fill();
  select.disabled = !view.editable;
  select.addEventListener("change", () => {
    const pos = getPos();
    if (pos === undefined) return;
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, language: select.value }));
    view.focus();
  });

  return {
    dom,
    contentDOM: code,
    update(next) {
      if (next.type !== node.type) return false;
      const changed = next.attrs.language !== node.attrs.language;
      node = next;
      if (changed) fill();
      return true;
    },
    stopEvent: (e) => bar.contains(e.target as globalThis.Node),
    ignoreMutation: (m) => !code.contains(m.target),
  };
});

export interface MermaidState {
  enabled: boolean;
  dark: boolean;
}
export const mermaidKey = new PluginKey<MermaidState>("kedalion.richMermaid");

function preview(source: string, dark: boolean) {
  return (view: EditorView, getPos: () => number | undefined): HTMLElement => {
    const el = view.dom.ownerDocument.createElement("div");
    el.className = "md-mermaid md-mermaid-pending";
    el.contentEditable = "false";
    // A click on the diagram puts the cursor in its source.
    el.addEventListener("mousedown", (e) => {
      const end = getPos();
      if (end === undefined || !view.state.doc.resolve(end).nodeBefore) return;
      e.preventDefault();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end - 1)).scrollIntoView());
      view.focus();
    });
    void renderMermaid(source, dark).then((r) => {
      el.classList.remove("md-mermaid-pending");
      if ("svg" in r) return void (el.innerHTML = r.svg);
      const title = el.ownerDocument.createElement("div");
      title.className = "md-mermaid-error-message";
      title.textContent = `${S.mermaidError}: ${r.error}`;
      el.replaceChildren(title);
    });
    return el;
  };
}

/** A preview below each ```mermaid block; the source folds while the cursor is outside it. */
export const mermaidPlugin = (enabled: boolean) =>
  $prose(
    () =>
      new Plugin<MermaidState>({
        key: mermaidKey,
        state: {
          init: () => ({ enabled, dark: isDarkTheme() }),
          apply: (tr, old) => ({ ...old, ...(tr.getMeta(mermaidKey) as Partial<MermaidState> | undefined) }),
        },
        props: {
          decorations(state) {
            const s = mermaidKey.getState(state);
            if (!s?.enabled) return null;
            const decos: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name !== "code_block") return true;
              if (fenceName(String(node.attrs.language ?? "")) !== "mermaid" || !node.textContent.trim()) return false;
              const end = pos + node.nodeSize;
              if (state.selection.from < pos || state.selection.to > end) decos.push(Decoration.node(pos, end, { class: "md-mermaid-folded" }));
              decos.push(Decoration.widget(end, preview(node.textContent, s.dark), { key: `mermaid:${s.dark}:${node.textContent}`, side: -1, ignoreSelection: true }));
              return false;
            });
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
  );

export function insertMermaid(view: EditorView): boolean {
  const type = view.state.schema.nodes.code_block;
  if (!type) return false;
  const node = type.create({ language: "mermaid" }, view.state.schema.text(MERMAID_SAMPLE));
  view.dispatch(view.state.tr.replaceSelectionWith(node).scrollIntoView());
  view.focus();
  return true;
}
