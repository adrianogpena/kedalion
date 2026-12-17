import type { AgentsCtx } from "../ctx";
import type { TerminalLike } from "./types";

const live = new WeakMap<AgentsCtx, Map<string, TerminalLike>>();

/** The live terminals of the shown session panes, by session id. */
export function liveTerminals(ctx: AgentsCtx): Map<string, TerminalLike> {
  let m = live.get(ctx);
  if (!m) live.set(ctx, (m = new Map()));
  return m;
}

/** Focuses the live terminal of a session once it has mounted (40 tries, 50 ms apart); gives up when the pane moved to another target. */
export async function focusTerminalWhenReady(ctx: AgentsCtx, id: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const f = ctx.focus.get();
    if (f?.kind !== "session" || f.id !== id) return;
    const term = liveTerminals(ctx).get(id);
    if (term) {
      term.focus();
      return;
    }
    await new Promise((res) => setTimeout(res, 50));
  }
}
