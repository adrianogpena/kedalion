import { loadUiState, saveUiState } from "../../../ui/src/core/ui-state";
import type { DevtoolsState, PaneId } from "./types";

export const UI_STATE_KEY = "kedalion.browser.ui";

const PANES: readonly PaneId[] = ["elements", "sources", "console", "network", "cookies", "storage", "rules", "device"];

type Rec = Record<string, unknown>;

const record = (v: unknown): Rec => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : {});

const pixels = (v: unknown, min: number, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(v, min), 900) : fallback);

/** The stored state cleaned (ranges clamped, unknown values replaced), or the first-use state. Never rejects. Spec: browser.md L318. */
export async function loadDevtoolsState(): Promise<DevtoolsState> {
  const stored = await loadUiState<unknown>(UI_STATE_KEY).catch(() => undefined);
  const d = record(record(stored).devtools);
  return {
    open: d.open === true,
    side: d.side === "bottom" ? "bottom" : "right",
    width: pixels(d.width, 280, 480),
    height: pixels(d.height, 120, 320),
    tab: PANES.find((p) => p === d.tab) ?? "elements",
  };
}

let writes: Promise<void> = Promise.resolve();

/** Debounced; keeps the other members of the stored value. */
export function saveDevtoolsState(state: DevtoolsState): void {
  const devtools = { ...state };
  // Chained so that an older read never overwrites a newer state. A failed read writes nothing.
  writes = writes
    .then(async () => {
      const stored = await loadUiState<unknown>(UI_STATE_KEY);
      saveUiState(UI_STATE_KEY, { ...record(stored), devtools });
    })
    .catch(() => {});
}
