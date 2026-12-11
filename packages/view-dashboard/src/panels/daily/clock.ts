import { loadUiState, saveUiState } from "../../../../ui/src/core/ui-state";

const UI_KEY = "kedalion.dashboard.ui";

export interface FocusState {
  total: number;
  left: number;
  endsAt: number | null;
}

export const DEFAULT_FOCUS: FocusState = { total: 25 * 60, left: 25 * 60, endsAt: null };

/** Timers and persistence the daily panels use; tests replace the members. */
export const deps = {
  now: (): number => Date.now(),
  setTimeout: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
  clearTimeout: (id: unknown): void => clearTimeout(id as ReturnType<typeof setTimeout>),
  setInterval: (fn: () => void, ms: number): unknown => setInterval(fn, ms),
  clearInterval: (id: unknown): void => clearInterval(id as ReturnType<typeof setInterval>),
  async loadFocus(): Promise<Partial<FocusState> | undefined> {
    const s = await loadUiState<Record<string, unknown>>(UI_KEY);
    return s?.focusTimer as Partial<FocusState> | undefined;
  },
  async saveFocus(state: FocusState): Promise<void> {
    const cur = (await loadUiState<Record<string, unknown>>(UI_KEY)) ?? {};
    saveUiState(UI_KEY, { ...cur, focusTimer: state });
  },
};
