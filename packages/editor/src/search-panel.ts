import { getSearchQuery, search, type SearchQuery, searchPanelOpen } from "@codemirror/search";
import type { Extension, Text } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

export const SEARCH_COUNT_LIMIT = 1000;

const searchStrings = {
  position: (index: number, total: number) => `${index || "–"} of ${total}`,
  over: (index: number) => `${index || "–"} of ${SEARCH_COUNT_LIMIT}+`,
};

interface Matches {
  doc: Text;
  query: SearchQuery;
  list: { from: number; to: number }[];
}

/** Adds "i of N" to CodeMirror's own search panel, which offers no hook of its own for it. */
const matchCount = ViewPlugin.fromClass(
  class {
    private cache: Matches | undefined;
    private readonly label: HTMLElement;

    constructor(view: EditorView) {
      this.label = view.dom.ownerDocument.createElement("span");
      this.label.className = "cm-search-count";
      this.label.setAttribute("aria-live", "polite");
    }

    update(u: ViewUpdate) {
      if (!searchPanelOpen(u.state)) {
        this.cache = undefined;
        return;
      }
      const same = searchPanelOpen(u.startState) && getSearchQuery(u.state).eq(getSearchQuery(u.startState));
      if (same && !u.docChanged && !u.selectionSet) return;
      // The panel is mounted by another plugin, so the label goes in after this update.
      u.view.requestMeasure({ key: this, read: () => null, write: (_, view) => this.render(view) });
    }

    private render(view: EditorView) {
      const anchor = view.dom.querySelector(".cm-search button[name=select]");
      if (!anchor) return;
      if (this.label.previousSibling !== anchor) anchor.after(this.label);
      const query = getSearchQuery(view.state);
      const text = query.valid ? this.count(view, query) : "";
      if (this.label.textContent !== text) this.label.textContent = text;
    }

    private count(view: EditorView, query: SearchQuery): string {
      const { doc, selection } = view.state;
      if (this.cache?.doc !== doc || !this.cache.query.eq(query)) {
        const list: Matches["list"] = [];
        const cursor = query.getCursor(view.state);
        for (let r = cursor.next(); !r.done && list.length <= SEARCH_COUNT_LIMIT; r = cursor.next()) list.push(r.value);
        this.cache = { doc, query, list };
      }
      const { list } = this.cache;
      const { from, to } = selection.main;
      const index = list.findIndex((m) => m.from === from && m.to === to) + 1;
      if (list.length <= SEARCH_COUNT_LIMIT) return searchStrings.position(index, list.length);
      return searchStrings.over(index > SEARCH_COUNT_LIMIT ? 0 : index);
    }
  },
);

// Inline flow is kept so the panel's own rows wrap in a narrow editor.
const searchLayout = EditorView.theme({
  ".cm-panel.cm-search": { padding: "4px 28px 4px 6px" },
  ".cm-panel.cm-search input.cm-textfield": { width: "14em", maxWidth: "calc(100% - 8px)", minWidth: "0" },
  ".cm-panel.cm-search label": { whiteSpace: "nowrap" },
  ".cm-panel.cm-search .cm-search-count": { display: "inline-block", margin: "0 .6em .2em 0", color: "var(--fg-muted)", fontSize: "var(--t-xs)", whiteSpace: "nowrap" },
});

export function searchExtension(): Extension {
  return [search({ top: true }), matchCount, searchLayout];
}
