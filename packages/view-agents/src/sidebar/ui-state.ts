import { loadUiState as coreLoad, saveUiState as corePut } from "../../../ui/src/core/ui-state";
import { notify } from "../../../ui/src/core/services";
import { defaultUiState, type AgentsCtx, type AgentsUiState } from "../ctx";
import { agentsSidebarStrings as S } from "@kedalion/strings";

export const UI_KEYS = {
  widths: "kedalion.agents.widths",
  sidebarHidden: "kedalion.agents.sidebarHidden",
  activeProject: "kedalion.agents.activeProject",
  sections: "kedalion.agents.sections",
} as const;

export const SIDEBAR_WIDTH = { min: 220, max: 520, def: 260 };

/** The stored-state backend: the core `ui.state.get` / `ui.state.put` pair by default. */
export interface UiStateDeps {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): void;
}

const coreDeps: UiStateDeps = { get: (k) => coreLoad<Record<string, unknown>>(k), put: (k, v) => corePut(k, v) };

export const clampSidebar = (v: number): number => Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, v)));

const rec = (x: unknown): Record<string, unknown> => (typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const strings = (x: unknown): string[] => (Array.isArray(x) ? [...new Set(x.filter((v): v is string => typeof v === "string"))] : []);

/** The value stored under one key, parsed with defaults for anything missing or malformed. */
export function parseKey<K extends keyof typeof UI_KEYS>(name: K, raw: unknown): AgentsUiState[K] {
  const r = rec(raw);
  const d = defaultUiState();
  switch (name) {
    case "widths":
      return { sidebar: typeof r.sidebar === "number" && Number.isFinite(r.sidebar) ? clampSidebar(r.sidebar) : d.widths.sidebar } as AgentsUiState[K];
    case "sidebarHidden":
      return (r.hidden === true) as AgentsUiState[K];
    case "activeProject":
      return (typeof r.path === "string" && r.path ? r.path : null) as AgentsUiState[K];
    default: {
      const order = Array.isArray(r.order) ? strings(r.order) : undefined;
      return { ...(order ? { order } : {}), collapsed: strings(r.collapsed), hidden: strings(r.hidden) } as AgentsUiState[K];
    }
  }
}

/** The value written under one key. */
export function serializeKey(name: keyof typeof UI_KEYS, state: AgentsUiState): unknown {
  if (name === "widths") return { sidebar: clampSidebar(state.widths.sidebar) };
  if (name === "sidebarHidden") return { hidden: state.sidebarHidden };
  if (name === "activeProject") return { path: state.activeProject };
  return { ...(state.sections.order ? { order: state.sections.order } : {}), collapsed: state.sections.collapsed, hidden: state.sections.hidden };
}

const NAMES = Object.keys(UI_KEYS) as Array<keyof typeof UI_KEYS>;

/** Loads the four stored keys. Keys that fail keep their defaults; `failed` lists them. */
export async function loadUiState(deps: UiStateDeps = coreDeps): Promise<{ stored: Partial<AgentsUiState>; failed: string[] }> {
  const stored: Partial<AgentsUiState> = {};
  const failed: string[] = [];
  await Promise.all(
    NAMES.map(async (name) => {
      try {
        const raw = await deps.get(UI_KEYS[name]);
        if (raw !== undefined && raw !== null) (stored as Record<string, unknown>)[name] = parseKey(name, raw);
      } catch {
        failed.push(UI_KEYS[name]);
      }
    }),
  );
  return { stored, failed };
}

/** Writes the keys of `names` from `state`. */
export function saveUiState(state: AgentsUiState, names: readonly (keyof typeof UI_KEYS)[] = NAMES, deps: UiStateDeps = coreDeps): void {
  for (const n of names) deps.put(UI_KEYS[n], serializeKey(n, state));
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Binds `ctx.ui` to the stored keys: loads them once (locally set keys win over the first load; `loaded` turns true,
 * failed loads use the defaults and show on the error bar) and saves every key that changes afterwards.
 */
export function bindUiState(ctx: AgentsCtx, deps: UiStateDeps = coreDeps): () => void {
  let alive = true;
  const touched = new Set<keyof typeof UI_KEYS>();
  let applying = false;
  let last = ctx.ui.get();

  const off = ctx.ui.subscribe((next) => {
    const prev = last;
    last = next;
    if (applying) return;
    const changed = NAMES.filter((n) => !same(serializeKey(n, prev), serializeKey(n, next)));
    if (!changed.length) return;
    if (!next.loaded) {
      for (const n of changed) touched.add(n);
      return;
    }
    saveUiState(next, changed, deps);
  });

  void loadUiState(deps).then(({ stored, failed }) => {
    if (!alive) return;
    const merged: AgentsUiState = { ...ctx.ui.get(), loaded: true };
    for (const n of NAMES) if (!touched.has(n) && n in stored) (merged as unknown as Record<string, unknown>)[n] = stored[n];
    applying = true;
    ctx.ui.set(merged);
    applying = false;
    last = merged;
    if (touched.size) saveUiState(merged, [...touched], deps);
    notify.errorBar("agents.uistate", failed.length ? S.uiStateFailed : undefined);
  });

  return () => {
    alive = false;
    off();
  };
}
