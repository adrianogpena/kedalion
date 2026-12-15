import { signal, type Signal } from "../../ui/src/core/signal";
import { call, search } from "./api";
import { createAgentsStore, type AgentsStore } from "./state/store";

export type PaneTarget =
  | { kind: "session"; id: string }
  | { kind: "project"; key: string }
  | { kind: "folder"; id: string }
  | { kind: "skills" }
  | { kind: "usage" }
  | { kind: "trash" }
  | { kind: "insight"; tab: string; sessionId: string };

export interface InsightTab {
  id: string;
  title: string;
  mount(el: HTMLElement, ctx: AgentsCtx, sessionId: string): () => void;
}

/** Persisted UI state (agents-ui.md § Persisted UI state): core `ui_state` keys, loaded and saved by the sidebar (g4). */
export interface AgentsUiState {
  /** `kedalion.agents.widths` `{sidebar}`: px, 220..520, default 260. */
  widths: { sidebar: number };
  /** `kedalion.agents.sidebarHidden` `{hidden}`: default false. */
  sidebarHidden: boolean;
  /** `kedalion.agents.activeProject` `{path}`. */
  activeProject: string | null;
  /** `kedalion.agents.sections` `{order?, collapsed[], hidden[]}`: default `collapsed` empty. */
  sections: { order?: string[]; collapsed: string[]; hidden: string[] };
  /** False until the stored keys have loaded ("Loading..." state). */
  loaded: boolean;
}

export const defaultUiState = (): AgentsUiState => ({
  widths: { sidebar: 260 },
  sidebarHidden: false,
  activeProject: null,
  sections: { collapsed: [], hidden: [] },
  loaded: false,
});

export interface AgentsCtx {
  store: AgentsStore;
  call: typeof call;
  search: typeof search;
  selection: Signal<string[]>;
  focus: Signal<PaneTarget | null>;
  ui: Signal<AgentsUiState>;
  /** Moves the pane focus to `t`. */
  open(t: PaneTarget): void;
  /** Leaves the skills page for the pane it was opened from (none = empty pane). */
  back(): void;
}

/** A ctx over `store` (default: a new store). `call`/`search` are the real api functions; tests replace them on the returned object. */
export function createCtx(store: AgentsStore = createAgentsStore()): AgentsCtx {
  const focus = signal<PaneTarget | null>(null);
  let returnTo: PaneTarget | null = null;
  return {
    store,
    call,
    search,
    selection: signal<string[]>([]),
    focus,
    ui: signal<AgentsUiState>(defaultUiState()),
    open: (t) => {
      const cur = focus.get();
      if (t.kind === "skills" && cur && cur.kind !== "skills") returnTo = cur;
      focus.set(t);
    },
    back: () => {
      const t = returnTo;
      returnTo = null;
      focus.set(t);
    },
  };
}
