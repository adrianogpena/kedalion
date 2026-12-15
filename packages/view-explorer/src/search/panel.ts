/** The search panel (explorer.md, Search): shown over the tree of a project, on Nocturne's `nc-search-panel`. */
import type { SearchHit } from "@kedalion/contract/explorer";
import { appendTokens, highlightLines, type Token } from "@kedalion/editor";
import { copyText } from "@kedalion/nocturne/clipboard-copy.js";
import { html } from "@kedalion/nocturne/escaping.js";
import "@kedalion/nocturne/search-panel.js";
import { openMenu } from "../actions/menu-view";
import { baseName } from "../actions/paths";
import { fileIcon } from "../model/icons";
import { type Association, languageFor } from "../model/kinds";
import type { Sidebar } from "../sidebar";
import { explorerSearchStrings as S } from "@kedalion/strings";
import type { ExplorerState } from "../types";
import { markRange, parseTerms, type Terms } from "./query";
import "./search.css";

const MAX_SHOWN = 500;
const ERROR_KEY = "explorer.search";

interface PanelElement extends HTMLElement {
  setup(opts: {
    source(q: string, run: { content: boolean; signal: AbortSignal; onItem(hit: SearchHit): void }): Promise<void>;
    open(hit: SearchHit): void;
    close(): void;
    context(hit: SearchHit, at: { x: number; y: number }): void;
    max: number;
    folders: boolean;
    icon(hit: SearchHit): string;
    find(path: string, q: string): [number, number] | null;
    line(el: HTMLElement, hit: SearchHit, q: string): void;
  }): void;
  focusBox(): void;
}

export interface SearchPanelOptions {
  sidebar: Pick<Sidebar, "cover" | "focused" | "reveal">;
  copyText?: (text: string) => Promise<boolean>;
}

export interface SearchPanel {
  /** Ctrl+Shift+F: over the tree of `project`, else of the focused tree; an open panel gets the focus. */
  open(project?: string): void;
  /** Drops the query and the results. */
  close(): void;
}

export function createSearchPanel(state: ExplorerState, opts: SearchPanelOptions): SearchPanel {
  const { deps, ui, workspace, projects } = state;
  let shown: { el: PanelElement; project: string } | undefined;

  /** Parsed once per query, not once per hit. */
  let last: { q: string; terms: Terms } = { q: "", terms: parseTerms("") };
  const termsOf = (q: string): Terms => {
    if (last.q !== q) last = { q, terms: parseTerms(q) };
    return last.terms;
  };

  /** The server matches names, not paths. */
  function findInPath(path: string, q: string): [number, number] | null {
    const from = path.lastIndexOf("/") + 1;
    const at = markRange(termsOf(q), path.slice(from));
    return at && [at[0] + from, at[1] + from];
  }

  /** The line in the colours of the file's language, the matched term marked. */
  function line(el: HTMLElement, hit: SearchHit, q: string): void {
    const text = hit.text ?? "";
    const at = markRange(termsOf(q), text);
    const paint = (tokens: readonly Token[]) => {
      el.textContent = "";
      if (!at) return appendTokens(el, tokens);
      const before: Token[] = [];
      const after: Token[] = [];
      let from = 0;
      for (const t of tokens) {
        const to = from + t.text.length;
        if (from < at[0]) before.push({ text: t.text.slice(0, at[0] - from), classes: t.classes });
        if (to > at[1]) after.push({ text: t.text.slice(Math.max(0, at[1] - from)), classes: t.classes });
        from = to;
      }
      const mark = el.ownerDocument.createElement("mark");
      mark.textContent = text.slice(at[0], at[1]);
      appendTokens(el, before);
      el.append(mark);
      appendTokens(el, after);
    };
    paint([{ text, classes: "" }]);
    const language = languageFor(baseName(hit.path), deps.setting<Association[] | undefined>("explorer.fileAssociations"), text);
    void highlightLines(text, language)
      .then((lines) => lines?.[0] && paint(lines[0]))
      .catch(() => undefined);
  }

  function openHit(project: string, hit: SearchHit): void {
    if (hit.kind === "dir") {
      close();
      void opts.sidebar.reveal({ project, path: hit.path }, { focus: true });
      return;
    }
    const preview = deps.setting<boolean | undefined>("explorer.previewTabs") ?? true;
    workspace.openFile({ project, path: hit.path }, { preview, line: hit.line });
  }

  async function copy(text: string): Promise<void> {
    if (await (opts.copyText ?? copyText)(text)) deps.notify.notice(S.copied);
    else deps.notify.errorBar(ERROR_KEY, S.copyFailed);
  }

  function menu(doc: Document, project: string, hit: SearchHit, at: { x: number; y: number }): void {
    openMenu(
      doc,
      S.panel,
      [
        { label: S.openFile, icon: "file", disabled: hit.kind === "dir", run: () => openHit(project, hit) },
        { label: S.copyPath, icon: "copy", run: () => void copy(hit.path) },
        { label: S.copyPathLine, disabled: !hit.line, run: () => void copy(`${hit.path}:${hit.line}`) },
      ],
      at.x,
      at.y,
    );
  }

  function close(): void {
    if (!shown) return;
    shown.el.remove();
    shown = undefined;
    opts.sidebar.cover();
  }

  function create(doc: Document, project: string): PanelElement {
    const name = projects.get(project)?.name ?? project;
    const el = doc.createElement("nc-search-panel") as PanelElement;
    el.className = "ex-search";
    el.setAttribute("aria-label", S.panel);
    el.innerHTML = String(html`<div class="nc-sp-head">
        <form role="search"><input class="nc-input" type="search" placeholder="${S.placeholder(name)}" aria-label="${S.query}" title="${S.syntax}" autocomplete="off" spellcheck="false"></form>
        <button class="nc-btn" data-size="sm" type="button" aria-pressed="true" data-content>${S.content}</button>
        <button class="nc-btn" data-size="sm" data-variant="quiet" data-icon type="button" data-close title="${S.close}" aria-label="${S.close}"><svg class="nc-icon" aria-hidden="true"><use href="#i-x"/></svg></button>
      </div>
      <p class="nc-sp-status" role="status"></p>
      <div class="nc-sp-hits nc-ring-inset" role="list" aria-label="${S.results}"></div>`);
    return el;
  }

  return {
    open(target) {
      // Uncovered first: a sidebar that was never open has no tree yet.
      workspace.maximized.set(undefined);
      if (ui.state.get().collapsed) ui.patch({ collapsed: false });
      const project = target ?? opts.sidebar.focused()?.project?.id;
      if (!project) return;
      // The sidebar drops the panel when its tree changes project.
      if (shown?.project === project && shown.el.isConnected) return shown.el.focusBox();
      close();
      const doc = document;
      const el = create(doc, project);
      shown = { el, project };
      opts.sidebar.cover(el);
      el.setup({
        source: (q, { content, signal, onItem }) =>
          deps.stream("files.search", { root: project, q, content, exclude: deps.setting<string[] | undefined>("explorer.exclude") ?? [] }, onItem, signal),
        open: (hit) => openHit(project, hit),
        close,
        context: (hit, at) => menu(doc, project, hit, at),
        max: MAX_SHOWN,
        folders: true,
        icon: (hit) => (hit.kind === "dir" ? "folder" : fileIcon(baseName(hit.path)).slice(2)),
        find: findInPath,
        line,
      });
      el.focusBox();
    },
    close,
  };
}
