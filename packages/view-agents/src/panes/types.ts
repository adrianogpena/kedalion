import type { AgentSessionView } from "@kedalion/contract/agents";
import type { ActionMenuItem, PreparedLaunch } from "../actions/model";
import type { AgentsCtx, PaneTarget } from "../ctx";

export type InsightTarget = Extract<PaneTarget, { kind: "insight" }>;

export interface TerminalLike {
  focus(): void;
  /** Connects again after the terminal was taken over by another window (`detached`). */
  retry?(): void;
  /** Sends `text` and Enter to the process. */
  submit?(text: string): void;
  destroy(): void;
}

export interface TerminalOptionsLike {
  open(): Promise<{ session: string; ticket: string }>;
  view: "interactive" | "preview";
  settings: Record<string, unknown>;
  autoFocus?: boolean;
  appKey?(e: KeyboardEvent): boolean;
  onExit?(code: number | null): void;
  onStatus?(status: string): void;
}

/** What the host (g13) hands to `mountPane`: the pages of the other targets and the session actions. */
export interface PaneParts {
  skills(el: HTMLElement, ctx: AgentsCtx): () => void;
  usage(el: HTMLElement, ctx: AgentsCtx): () => void;
  trash(el: HTMLElement, ctx: AgentsCtx): () => void;
  insight(el: HTMLElement, ctx: AgentsCtx, target: InsightTarget): () => void;
  /** Action menu items for rows (`sessionActions(ctx).menuFor`); the head runs its buttons through them. */
  headActions(ids: string[]): ActionMenuItem[];
  /** A launch `prepare` returned for this session id (Start, Restart, Take over, new session); consumed once. */
  takePrepared?(sessionId: string): PreparedLaunch | undefined;
  /** Test and host seams. */
  loadTerminal?(): Promise<(el: HTMLElement, o: TerminalOptionsLike) => TerminalLike>;
  openTerminal?(opts: { cols: number; rows: number; launcher?: { kind: string; args?: unknown }; dir?: string }): Promise<{ session: string; ticket: string }>;
  attachTerminal?(agentSessionId: string, launchId?: string | null): Promise<{ session: string; ticket: string }>;
  closeTerminal?(session: string): Promise<void>;
}

export interface Pane {
  /** The store changed: refresh without remounting. */
  update(): void;
  destroy(): void;
}

export interface SessionPaneEnv {
  ctx: AgentsCtx;
  parts: PaneParts;
  id: string;
  /** The current store row of the session, undefined while it is not listed yet. */
  session(): AgentSessionView | undefined;
  prepared?: PreparedLaunch | undefined;
  /** The ended live terminal was closed: the pane reads stopped. */
  onClosed(): void;
  /** The process of the live terminal exited (stopped here, `/exit`, crash): the pane switches to the stopped view with the transcript. */
  onEnded(): void;
}
