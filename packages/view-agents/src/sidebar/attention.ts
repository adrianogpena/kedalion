import type { AgentSessionView, AgentStatus } from "@kedalion/contract/agents";
import { effect } from "../../../ui/src/core/signal";
import type { AgentsCtx } from "../ctx";

/** done, error and exited carry an unseen mark until the session is looked at. */
export const isUnseenStatus = (s: AgentStatus): boolean => s === "done" || s === "error" || s === "exited";

export interface Stamp {
  status: AgentStatus;
  since: number;
}

export type Stamps = ReadonlyMap<string, Stamp>;

export const stampsOf = (sessions: readonly AgentSessionView[]): Map<string, Stamp> => new Map(sessions.map((s) => [s.id, { status: s.status, since: s.statusSince }]));

/**
 * The on-screen session is marked seen as its stamp is made: when the window is focused and a done, error or exited
 * stamp is new (another status before, or a newer `since`) for the selected session. An existing stamp is left alone,
 * so a session marked unread stays unread until it is selected again.
 */
export function seenOnStamp(prev: Stamps, sessions: readonly AgentSessionView[], selectedId: string | undefined, windowFocused: boolean): string | undefined {
  if (!windowFocused || !selectedId) return undefined;
  const s = sessions.find((x) => x.id === selectedId);
  if (!s || !isUnseenStatus(s.status)) return undefined;
  const before = prev.get(s.id);
  if (before && before.status === s.status && before.since === s.statusSince) return undefined;
  return s.id;
}

/** The id the server is told is on screen: the selected session while the window is focused and visible, else null. */
export const shownTarget = (selectedId: string | undefined, windowFocused: boolean, visible: boolean): string | null => (selectedId && windowFocused && visible ? selectedId : null);

export interface AttentionDeps {
  /** Window focus and visibility; default from `document`. */
  isFocused?(): boolean;
  isVisible?(): boolean;
  target?: EventTarget;
}

/**
 * Selection marks a session seen and the shown-session report. Sends are serialised in call order; the report is
 * re-sent on focus, blur and visibility change and is null when the view closes.
 */
export function mountAttention(ctx: AgentsCtx, deps: AttentionDeps = {}): () => void {
  const isFocused = deps.isFocused ?? (() => document.hasFocus());
  const isVisible = deps.isVisible ?? (() => document.visibilityState !== "hidden");
  const win: EventTarget = deps.target ?? window;
  let queue: Promise<unknown> = Promise.resolve();
  const send = <N extends "seen" | "shown">(name: N, input: N extends "seen" ? { sessionId: string } : { sessionId: string | null }): void => {
    const run = (): Promise<unknown> => (ctx.call as (n: string, i: unknown) => Promise<unknown>)(name, input).catch(() => {});
    queue = queue.then(run, run);
  };

  const selected = (): string | undefined => {
    const f = ctx.focus.get();
    return f?.kind === "session" ? f.id : undefined;
  };
  const byId = (id: string): AgentSessionView | undefined => ctx.store.sessions.get().find((s) => s.id === id);

  let stamps: Stamps = stampsOf(ctx.store.sessions.get());
  let lastSeenSelect: string | undefined;

  const report = (): void => send("shown", { sessionId: shownTarget(selected(), isFocused(), isVisible()) });

  const stopFocus = effect(() => {
    const id = selected();
    if (id === lastSeenSelect) return;
    lastSeenSelect = id;
    if (!id) {
      report();
      return;
    }
    const s = byId(id);
    if (s && isUnseenStatus(s.status)) send("seen", { sessionId: id });
    report();
  });

  const stopSessions = ctx.store.sessions.subscribe((list) => {
    const id = seenOnStamp(stamps, list, selected(), isFocused());
    stamps = stampsOf(list);
    if (id) send("seen", { sessionId: id });
  });

  const onFocus = (): void => {
    const id = selected();
    const s = id ? byId(id) : undefined;
    if (id && s && isUnseenStatus(s.status) && isFocused()) send("seen", { sessionId: id });
    report();
  };
  win.addEventListener("focus", onFocus);
  win.addEventListener("blur", report);
  const doc = typeof document !== "undefined" ? document : undefined;
  doc?.addEventListener("visibilitychange", report);

  return () => {
    stopFocus();
    stopSessions();
    win.removeEventListener("focus", onFocus);
    win.removeEventListener("blur", report);
    doc?.removeEventListener("visibilitychange", report);
    send("shown", { sessionId: null });
  };
}
