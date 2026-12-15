/**
 * The life of the sessions of terminal tabs, over all tabs, mounted or not: a session no tab shows any more is
 * closed, and closing a tab with a running program asks.
 */
import { explorerTerminalTabStrings as S } from "@kedalion/strings";
import type { ExplorerState, Route } from "../types";
import { type TerminalApi, terminalApi } from "./api";

const sessionsOf = (routes: readonly Route[]): string[] => routes.flatMap((r) => (r.kind === "terminal" && r.session ? [r.session] : []));

/** Returns the cleanup, which leaves the sessions running. */
export function watchTerminals(state: Pick<ExplorerState, "deps" | "workspace">, api: TerminalApi = terminalApi): () => void {
  const { workspace, deps } = state;
  const shown = () => new Set(sessionsOf(workspace.layout.get().panes.flatMap((p) => p.tabs.map((t) => t.route))));
  let held = shown();

  const unsubscribe = workspace.layout.subscribe(() => {
    const now = shown();
    // An unknown id is fine for the server; a failure leaves nothing to do here.
    for (const id of held) if (!now.has(id)) void api.close(id).catch(() => {});
    held = now;
  });

  const unguard = workspace.addCloseGuard(async (routes) => {
    const closing = sessionsOf(routes);
    if (!closing.length) return true;
    const list = await api.sessions().catch(() => []);
    if (!list.some((s) => closing.includes(s.id) && s.running && s.exited === undefined)) return true;
    return (await deps.ask.confirm({ title: S.closeTitle, message: S.closeText, ok: S.closeOk, danger: true })).ok;
  });

  return () => {
    unsubscribe();
    unguard();
  };
}
