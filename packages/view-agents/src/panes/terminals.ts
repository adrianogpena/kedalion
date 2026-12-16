import type { AgentsCtx } from "../ctx";
import type { TerminalLike } from "./types";

const live = new WeakMap<AgentsCtx, Map<string, TerminalLike>>();

/** The live terminals of the shown session panes, by session id. */
export function liveTerminals(ctx: AgentsCtx): Map<string, TerminalLike> {
  let m = live.get(ctx);
  if (!m) live.set(ctx, (m = new Map()));
  return m;
}
