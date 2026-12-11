import { getChunks, getOriginalDoc, MergeView, unifiedMergeView } from "@codemirror/merge";
import { searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { loadLanguage, resolveLanguage } from "../languages";
import { themeExtension } from "../theme";
import { alignWhitespace, chunkAt, lineStats, stepChunk } from "./lines";

export type DiffMode = "inline" | "split";

export interface DiffStats {
  /** Number of change blocks. */
  total: number;
  /** The block the cursor is in, or -1. */
  index: number;
  added: number;
  removed: number;
}

export interface DiffConfig {
  before: string;
  after: string;
  language?: string;
  mode: DiffMode;
  ignoreWhitespace?: boolean;
  /** Off (default): unchanged lines are collapsed (margin 3, min 4). */
  wholeFile?: boolean;
  wrap?: boolean;
  onStats?(stats: DiffStats): void;
}

export interface Diff {
  /** Moves the cursor to the next change (wraps around); false without changes. */
  next(): boolean;
  prev(): boolean;
  setMode(mode: DiffMode): void;
  setIgnoreWhitespace(on: boolean): void;
  setWholeFile(on: boolean): void;
  setWrap(on: boolean): void;
  setTexts(before: string, after: string): void;
  setLanguage(language: string | undefined): void;
  stats(): DiffStats;
  /** Line (1-based) of the cursor in the modified text. */
  cursorLine(): number;
  destroy(): void;
}

export const COLLAPSE = { margin: 3, minSize: 4 } as const;
const NO_STATS: DiffStats = { total: 0, index: -1, added: 0, removed: 0 };

/** Read-only diff of two texts, side by side (`split`) or unified (`inline`). */
export function createDiff(el: HTMLElement, config: DiffConfig): Diff {
  const cfg = { ...config, language: config.language };
  const compartment = new Compartment();
  let merge: MergeView | null = null;
  let unified: EditorView | null = null;
  let stats = NO_STATS;
  let current = 0;
  let langToken = 0;
  let gone = false;

  const target = () => merge?.b ?? unified;

  const refresh = () => {
    const v = target();
    const chunks = v && getChunks(v.state)?.chunks;
    if (!v || !chunks) return;
    const index = chunkAt(chunks, v.state.selection.main.head, v.state.doc.length);
    if (index >= 0) current = index;
    const next = { total: chunks.length, index, ...lineStats(merge?.a.state.doc ?? getOriginalDoc(v.state), v.state.doc, chunks) };
    if (next.total === stats.total && next.index === stats.index && next.added === stats.added && next.removed === stats.removed) return;
    stats = next;
    cfg.onStats?.(stats);
  };

  const show = (index: number) => {
    const v = target();
    const chunk = v && getChunks(v.state)?.chunks[index];
    if (!v || !chunk) return false;
    const pos = Math.min(chunk.fromB, v.state.doc.length);
    v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    return true;
  };

  const go = (dir: 1 | -1) => {
    const v = target();
    const chunks = v && getChunks(v.state)?.chunks;
    if (!v || !chunks) return false;
    v.focus();
    return show(stepChunk(chunks, v.state.selection.main.head, v.state.doc.length, dir));
  };

  const base = (): Extension => [
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    drawSelection(),
    lineNumbers(),
    keymap.of(searchKeymap),
    compartment.of([]),
    themeExtension,
  ];

  const applyLanguage = () => {
    const id = resolveLanguage(cfg.language);
    const token = ++langToken;
    const views = () => [merge?.a, merge?.b, unified].filter((v): v is EditorView => !!v);
    if (!id) {
      for (const v of views()) v.dispatch({ effects: compartment.reconfigure([]) });
      return;
    }
    void loadLanguage(id)
      .then((support) => {
        if (gone || token !== langToken) return;
        for (const v of views()) v.dispatch({ effects: compartment.reconfigure(support) });
      })
      .catch(() => undefined);
  };

  const teardown = () => {
    merge?.destroy();
    unified?.destroy();
    merge = null;
    unified = null;
  };

  const build = () => {
    teardown();
    const original = cfg.ignoreWhitespace ? alignWhitespace(cfg.before, cfg.after) : cfg.before;
    const collapseUnchanged = cfg.wholeFile ? undefined : { ...COLLAPSE };
    const shared: Extension = [keymap.of([{ key: "F7", run: () => go(1), shift: () => go(-1) }]), cfg.wrap ? EditorView.lineWrapping : []];
    const tracked: Extension = [shared, EditorView.updateListener.of(refresh)];
    if (cfg.mode === "split") {
      merge = new MergeView({
        parent: el,
        a: { doc: original, extensions: [shared, base()] },
        b: { doc: cfg.after, extensions: [tracked, base()] },
        collapseUnchanged,
        highlightChanges: true,
        gutter: true,
      });
    } else {
      unified = new EditorView({
        parent: el,
        state: EditorState.create({
          doc: cfg.after,
          extensions: [tracked, base(), unifiedMergeView({ original, mergeControls: false, collapseUnchanged })],
        }),
      });
    }
    el.classList.add("ed-diff");
    el.dataset.mode = cfg.mode;
    applyLanguage();
    stats = NO_STATS;
    show(current);
    refresh();
  };

  build();

  return {
    next: () => go(1),
    prev: () => go(-1),
    setMode(mode) {
      if (mode === cfg.mode) return;
      cfg.mode = mode;
      build();
    },
    setIgnoreWhitespace(on) {
      if (on === !!cfg.ignoreWhitespace) return;
      cfg.ignoreWhitespace = on;
      build();
    },
    setWholeFile(on) {
      if (on === !!cfg.wholeFile) return;
      cfg.wholeFile = on;
      build();
    },
    setWrap(on) {
      if (on === !!cfg.wrap) return;
      cfg.wrap = on;
      build();
    },
    setTexts(before, after) {
      if (before === cfg.before && after === cfg.after) return;
      cfg.before = before;
      cfg.after = after;
      build();
    },
    setLanguage(language) {
      cfg.language = language;
      applyLanguage();
    },
    stats: () => stats,
    cursorLine() {
      const v = target();
      return v ? v.state.doc.lineAt(v.state.selection.main.head).number : 1;
    },
    destroy() {
      gone = true;
      teardown();
      el.classList.remove("ed-diff");
      delete el.dataset.mode;
    },
  };
}
