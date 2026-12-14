/** `kedalion.explorer.ui` (explorer.md L64). */
import { signal } from "../../../ui/src/core/signal";
import { flushUiState, loadUiState, saveUiState } from "../../../ui/src/core/ui-state";
import type { ExplorerUi, UiState } from "../types";

export interface UiStateIo {
  load(key: string): Promise<unknown>;
  save(key: string, value: unknown): void;
  flush(): Promise<void>;
}

const SAVE_MS = 500;

/** The io over `ui.state`: the spec's 500 ms pause is kept here (the ui package's own is 300 ms), then sent at once. */
export function uiStateIo(): UiStateIo {
  let waiting: { key: string; value: unknown; timer: ReturnType<typeof setTimeout> } | undefined;
  const flush = () => {
    if (waiting) {
      clearTimeout(waiting.timer);
      saveUiState(waiting.key, waiting.value);
      waiting = undefined;
    }
    return flushUiState();
  };
  return {
    load: async (key) => (waiting?.key === key ? waiting.value : loadUiState(key)),
    save(key, value) {
      if (waiting) clearTimeout(waiting.timer);
      waiting = { key, value, timer: setTimeout(() => void flush(), SAVE_MS) };
    },
    flush,
  };
}

const KEY = "kedalion.explorer.ui";
const MAX_EXPANDED = 2000;
/** The `ui.state.put` limit, in UTF-8 bytes of the JSON. */
const MAX_BYTES = 64 * 1024;
const ID = /^[\w-]{1,64}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

function pair(v: unknown, fallback: [number, number]): [number, number] {
  if (!Array.isArray(v) || v.length !== 2) return fallback;
  const [a, b] = v as unknown[];
  if (typeof a !== "number" || typeof b !== "number" || !(a > 0) || !(b > 0)) return fallback;
  return Math.abs(a + b - 1) <= 0.01 ? [a, b] : fallback;
}

/** The entries of a stored record that `read` accepts. */
function record<T>(v: unknown, read: (value: unknown, key: string) => T | undefined): Record<string, T> {
  if (!isRecord(v)) return {};
  return Object.fromEntries(
    Object.entries(v).flatMap(([key, value]) => {
      const out = read(value, key);
      return out === undefined ? [] : [[key, out] as const];
    }),
  );
}

function parse(v: unknown): ExplorerUi {
  const s = isRecord(v) ? v : {};
  const trees = s.trees;
  return {
    sizes: pair(s.sizes, [0.25, 0.75]),
    collapsed: isBool(s.collapsed) ? s.collapsed : false,
    expanded: record(s.expanded, (ids, project) =>
      ID.test(project) && Array.isArray(ids)
        ? ids.filter((n): n is string => typeof n === "string" && n.startsWith(`${project}:`))
        : undefined,
    ),
    trees: Array.isArray(trees) && trees.length <= 2 && trees.every(isId) ? [...trees] : [],
    treeSizes: pair(s.treeSizes, [0.5, 0.5]),
    sqlSizes: pair(s.sqlSizes, [0.5, 0.5]),
    connections: record(s.connections, (c, project) => (ID.test(project) && isId(c) ? c : undefined)),
    markdownMode: record(s.markdownMode, (m) => (m === "rich" || m === "source" ? m : undefined)),
    showExcluded: record(s.showExcluded, (b) => (isBool(b) ? b : undefined)),
  };
}

const bytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;

/** Keeps the last 2000 expanded nodes per project, then drops the oldest of the longest list until the value fits. */
function trim(s: ExplorerUi): ExplorerUi {
  const expanded = Object.fromEntries(Object.entries(s.expanded).map(([p, ids]) => [p, ids.slice(-MAX_EXPANDED)]));
  const out = { ...s, expanded };
  let size = bytes(out);
  if (size <= MAX_BYTES) return out;
  const lists = Object.values(expanded).map((ids) => ({ ids, from: 0 }));
  while (size > MAX_BYTES) {
    let longest: (typeof lists)[number] | undefined;
    for (const l of lists) {
      if (l.ids.length > l.from && (!longest || l.ids.length - l.from > longest.ids.length - longest.from)) longest = l;
    }
    if (!longest) break;
    // The comma goes with the entry, except for the last one of a list.
    size -= bytes(longest.ids[longest.from]) + (longest.ids.length - longest.from > 1 ? 1 : 0);
    longest.from++;
  }
  let i = 0;
  out.expanded = Object.fromEntries(Object.keys(expanded).map((p) => [p, lists[i]!.ids.slice(lists[i++]!.from)]));
  return out;
}

const without = <T>(r: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(r).filter(([k]) => k !== key));

export function createUiState(io: UiStateIo): UiState {
  const state = signal<ExplorerUi>(parse(undefined));
  let loading: Promise<void> | undefined;
  let done = false;
  /** Changes made before the load finished; they apply on top of the stored value. */
  let early: ((s: ExplorerUi) => ExplorerUi)[] = [];

  const save = () => io.save(KEY, state.get());
  const change = (op: (s: ExplorerUi) => ExplorerUi) => {
    state.set(trim(op(state.get())));
    if (done) save();
    else early.push(op);
  };

  const read = async () => {
    const stored = await Promise.resolve()
      .then(() => io.load(KEY))
      .catch(() => undefined);
    state.set(trim(early.reduce((s, op) => op(s), parse(stored))));
    done = true;
    if (early.length) save();
    early = [];
  };

  return {
    state,
    load: () => (loading ??= read()),
    patch: (p) => change((s) => ({ ...s, ...p })),
    forget: (project) =>
      change((s) => ({
        ...s,
        expanded: without(s.expanded, project),
        trees: s.trees.filter((id) => id !== project),
        connections: without(s.connections, project),
        showExcluded: without(s.showExcluded, project),
      })),
    async flush() {
      if (early.length) await loading;
      await io.flush();
    },
  };
}
