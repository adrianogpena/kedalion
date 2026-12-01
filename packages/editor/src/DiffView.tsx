import { getChunks, getOriginalDoc, MergeView, originalDocChangeEffect, unifiedMergeView } from '@codemirror/merge';
import { searchKeymap } from '@codemirror/search';
import { ChangeSet, Compartment, EditorState, type Extension } from '@codemirror/state';
import { drawSelection, EditorView, keymap, lineNumbers } from '@codemirror/view';
import { Button, IconButton, t } from '@kedalion/ui';
import { forwardRef, type ReactNode, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { alignWhitespace, chunkAt, lineStats, stepChunk } from './diff-lines';
import { type Lang, languageFor } from './languages';
import { themeExtension } from './theme';

export type DiffMode = 'split' | 'inline';

/** Imperative API: move the selection to the next/previous change (F7 / Shift+F7). */
export interface DiffViewHandle {
  next(): boolean;
  prev(): boolean;
}

export interface DiffViewProps {
  original: string;
  modified: string;
  lang?: Lang;
  mode: DiffMode;
  /** When given, a Split/Inline toggle is shown above the diff. */
  onModeChange?: (mode: DiffMode) => void;
  modeLabels?: { split: string; inline: string };
  /** When given, an Open file button passes the line (1-based, in `modified`) of the cursor, which follows the changes. */
  onOpenFile?: (line: number) => void;
  /** Controls of the caller, at the start of the toolbar. */
  toolbar?: ReactNode;
}

const COLLAPSE = { margin: 3, minSize: 4 };
/** View toggles, shared by every diff until the app closes. */
const toggles = { wholeFile: false, wrap: false, ignoreSpace: false };
const TOGGLE_LABELS = { wholeFile: 'diff.wholeFile', wrap: 'diff.wrap', ignoreSpace: 'diff.ignoreSpace' } as const;
const NO_CHANGES = { total: 0, index: -1, added: 0, removed: 0 };

const baseExt = (lang: Compartment, l: Lang): Extension => [
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
  drawSelection(),
  lineNumbers(),
  keymap.of(searchKeymap),
  lang.of(languageFor(l)),
  themeExtension,
];

const replaceAll = (v: EditorView, text: string) => {
  if (v.state.doc.toString() !== text) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
};

/** Read-only diff of two strings: side by side (`split`) or unified (`inline`). */
export const DiffView = forwardRef<DiffViewHandle, DiffViewProps>(function DiffView(
  { original, modified, lang = 'text', mode, onModeChange, modeLabels = { split: 'Split', inline: 'Inline' }, onOpenFile, toolbar },
  ref,
) {
  const host = useRef<HTMLDivElement>(null);
  const merge = useRef<MergeView | null>(null);
  const unified = useRef<EditorView | null>(null);
  const langA = useRef(new Compartment()).current;
  const langB = useRef(new Compartment()).current;
  const [view, setView] = useState({ ...toggles });
  const [changes, setChanges] = useState(NO_CHANGES);
  /** The last change the cursor was in; kept when the view is rebuilt by a toggle. */
  const current = useRef(0);
  const compared = useMemo(() => (view.ignoreSpace ? alignWhitespace(original, modified) : original), [original, modified, view.ignoreSpace]);
  const latest = useRef({ original: compared, modified, lang });
  latest.current = { original: compared, modified, lang };

  /** The editor of the modified side. */
  const target = () => merge.current?.b ?? unified.current;

  const refresh = () => {
    const v = target();
    const chunks = v && getChunks(v.state)?.chunks;
    if (!v || !chunks) return;
    const index = chunkAt(chunks, v.state.selection.main.head, v.state.doc.length);
    if (index >= 0) current.current = index;
    const next = { total: chunks.length, index, ...lineStats(merge.current?.a.state.doc ?? getOriginalDoc(v.state), v.state.doc, chunks) };
    setChanges((old) => (old.total === next.total && old.index === next.index && old.added === next.added && old.removed === next.removed ? old : next));
  };

  /** Puts the cursor on change `index` and scrolls it to the middle. */
  const show = (index: number) => {
    const v = target();
    const chunk = v && getChunks(v.state)?.chunks[index];
    if (!v || !chunk) return false;
    const pos = Math.min(chunk.fromB, v.state.doc.length);
    v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    return true;
  };

  const go = (dir: 1 | -1) => {
    const v = target();
    const chunks = v && getChunks(v.state)?.chunks;
    if (!v || !chunks) return false;
    v.focus();
    return show(stepChunk(chunks, v.state.selection.main.head, v.state.doc.length, dir));
  };
  const goRef = useRef(go);
  goRef.current = go;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  const flip = (key: keyof typeof toggles) => {
    toggles[key] = !view[key];
    setView({ ...view, [key]: !view[key] });
  };

  useEffect(() => {
    const { original, modified, lang } = latest.current;
    const collapseUnchanged = view.wholeFile ? undefined : COLLAPSE;
    const shared: Extension = [
      keymap.of([{ key: 'F7', run: () => goRef.current(1), shift: () => goRef.current(-1) }]),
      view.wrap ? EditorView.lineWrapping : [],
    ];
    const tracked: Extension = [shared, EditorView.updateListener.of(() => refreshRef.current())];
    if (mode === 'split') {
      merge.current = new MergeView({
        parent: host.current!,
        a: { doc: original, extensions: [shared, baseExt(langA, lang)] },
        b: { doc: modified, extensions: [tracked, baseExt(langB, lang)] },
        collapseUnchanged,
        highlightChanges: true,
        gutter: true,
      });
    } else {
      unified.current = new EditorView({
        parent: host.current!,
        state: EditorState.create({
          doc: modified,
          extensions: [tracked, baseExt(langB, lang), unifiedMergeView({ original, mergeControls: false, collapseUnchanged })],
        }),
      });
    }
    show(current.current);
    refreshRef.current();
    return () => {
      merge.current?.destroy();
      unified.current?.destroy();
      merge.current = null;
      unified.current = null;
    };
  }, [mode, view.wholeFile, view.wrap, view.ignoreSpace]);

  useEffect(() => {
    const m = merge.current;
    if (m) {
      replaceAll(m.a, compared);
      replaceAll(m.b, modified);
      return;
    }
    const u = unified.current;
    if (!u) return;
    const old = getOriginalDoc(u.state);
    if (old.toString() !== compared) {
      const changes = ChangeSet.of({ from: 0, to: old.length, insert: compared }, old.length);
      u.dispatch({ effects: originalDocChangeEffect(u.state, changes) });
    }
    replaceAll(u, modified);
  }, [compared, modified]);

  useEffect(() => {
    const m = merge.current;
    if (m) {
      m.a.dispatch({ effects: langA.reconfigure(languageFor(lang)) });
      m.b.dispatch({ effects: langB.reconfigure(languageFor(lang)) });
    } else unified.current?.dispatch({ effects: langB.reconfigure(languageFor(lang)) });
  }, [lang]);

  useImperativeHandle(ref, () => ({ next: () => goRef.current(1), prev: () => goRef.current(-1) }), []);

  const openFile = () => {
    const v = target();
    if (v) onOpenFile?.(v.state.doc.lineAt(v.state.selection.main.head).number);
  };

  return (
    <div className="diff-view">
      <div className="diff-view-bar">
        {toolbar}
        <IconButton icon="chevron-up" label={t('diff.prev')} disabled={!changes.total} onClick={() => go(-1)} />
        <IconButton icon="chevron-down" label={t('diff.next')} disabled={!changes.total} onClick={() => go(1)} />
        <span className="diff-view-count" aria-live="polite">
          {changes.index >= 0 ? t('diff.position', { index: changes.index + 1, total: changes.total }) : t('diff.total', { total: changes.total })}
        </span>
        <span className="diff-view-added">+{changes.added}</span>
        <span className="diff-view-removed">−{changes.removed}</span>
        <span className="diff-view-grow" />
        {(['wholeFile', 'wrap', 'ignoreSpace'] as const).map((key) => (
          <Button key={key} variant="ghost" size="sm" pressed={view[key]} onClick={() => flip(key)}>
            {t(TOGGLE_LABELS[key])}
          </Button>
        ))}
        {onOpenFile && (
          <Button variant="ghost" size="sm" icon="file" onClick={openFile}>
            {t('diff.openFile')}
          </Button>
        )}
        {onModeChange && (
          <div className="diff-view-modes" role="group">
            {(['split', 'inline'] as const).map((m) => (
              <Button title={modeLabels[m]} key={m} variant="ghost" size="sm" pressed={m === mode} onClick={() => onModeChange(m)}>
                {modeLabels[m]}
              </Button>
            ))}
          </div>
        )}
      </div>
      <div ref={host} className={`diff-view-body diff-${mode}`} />
    </div>
  );
});
