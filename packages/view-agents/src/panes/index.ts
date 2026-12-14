import type { AgentSessionView } from "@kedalion/contract/agents";
import { noAccounts } from "../actions/model";
import type { AgentsCtx } from "../ctx";
import { panesStrings as S } from "../strings/panes";
import "../css/panes.css";
import { emptyState, h } from "./dom";
import { paneKey, variantOf, type SessionVariant } from "./model";
import { mountFollow, mountLive, mountStopped } from "./session";
import { mountFolder, mountProject } from "./summary";
import type { Pane, PaneParts } from "./types";

export type { InsightTarget, Pane, PaneParts } from "./types";
export { paneKey, variantOf } from "./model";

interface Mounted {
  key: string;
  sessionId: string | null;
  pane: Pane;
}

/**
 * The pane of `ctx.focus`: a live terminal, a follow transcript, a stopped session card, a project or folder
 * summary, or one of the pages the host passes in `parts`. Switching target disposes the previous pane.
 */
export function mountPane(el: HTMLElement, ctx: AgentsCtx, parts: PaneParts): () => void {
  const root = h("div", "ag-pane");
  el.append(root);
  const closed = new Set<string>();
  let cur: Mounted | null = null;
  let destroyed = false;

  const sessionOf = (id: string): AgentSessionView | undefined => ctx.store.sessions.get().find((s) => s.id === id);

  function mountInto(key: string, build: (box: HTMLElement) => Pane, sessionId: string | null = null): void {
    cur?.pane.destroy();
    root.replaceChildren();
    const box = h("div", "ag-pane-view");
    root.append(box);
    const pane = build(box);
    cur = { key, sessionId, pane };
  }

  function mountSession(id: string): void {
    const s = sessionOf(id);
    if (s?.live) closed.delete(id);
    const staying = cur && cur.sessionId === id && "ended" in cur.pane && !closed.has(id) ? (cur.pane as Pane & { ended(): boolean }) : null;
    const prepared = staying && !staying.ended() ? undefined : parts.takePrepared?.(id);
    if (prepared) closed.delete(id);
    let variant: SessionVariant | "missing" = s ? variantOf(s) : "missing";
    if (prepared || (staying && !closed.has(id))) variant = "live";
    const key = paneKey({ kind: "session", id }, variant);
    if (cur && cur.key === key && !prepared) {
      cur.pane.update();
      return;
    }
    const env = { ctx, parts, id, session: () => sessionOf(id), prepared, onClosed: () => { closed.add(id); render(); } };
    if (variant === "missing") {
      mountInto(key, (box) => {
        box.append(emptyState(S.missingTitle, S.missingText));
        return { update() {}, destroy: () => box.replaceChildren() };
      });
    } else if (variant === "live") {
      mountInto(key, (box) => mountLive(box, env), id);
    } else if (variant === "follow") mountInto(key, (box) => mountFollow(box, env), id);
    else mountInto(key, (box) => mountStopped(box, env), id);
  }

  function render(): void {
    if (destroyed) return;
    const t = ctx.focus.get();
    if (!t) {
      if (cur?.key === "none") return;
      mountInto("none", (box) => {
        const state = emptyState(S.selectTitle, S.selectText);
        box.append(state);
        let alive = true;
        Promise.all([ctx.call("accounts.list", {}), ctx.call("projects.list", {})]).then(
          ([a, p]) => {
            if (!alive) return;
            if (noAccounts(a.accounts)) state.replaceWith(emptyState(S.noAccountTitle, S.noAccountText));
            else if (p.projects.length === 0) state.replaceWith(emptyState(S.noProjectsTitle, S.noProjectsText));
          },
          () => {},
        );
        return { update() {}, destroy: () => { alive = false; box.replaceChildren(); } };
      });
      return;
    }
    if (t.kind === "session") return mountSession(t.id);
    const key = paneKey(t, null);
    if (cur?.key === key) {
      cur.pane.update();
      return;
    }
    const page = (fn: (box: HTMLElement) => () => void) => (box: HTMLElement): Pane => {
      const stop = fn(box);
      return { update() {}, destroy: () => { stop(); box.replaceChildren(); } };
    };
    switch (t.kind) {
      case "project":
        return mountInto(key, (box) => mountProject(box, ctx, parts, t.key));
      case "folder":
        return mountInto(key, (box) => mountFolder(box, ctx, t.id));
      case "skills":
        return mountInto(key, page((box) => parts.skills(box, ctx)));
      case "usage":
        return mountInto(key, page((box) => parts.usage(box, ctx)));
      case "trash":
        return mountInto(key, page((box) => parts.trash(box, ctx)));
      case "insight":
        return mountInto(key, page((box) => parts.insight(box, ctx, t)));
    }
  }

  const unsub = [
    ctx.focus.subscribe(render),
    ctx.store.sessions.subscribe(render),
    ctx.store.git.subscribe(() => cur?.pane.update()),
    ctx.store.tree.subscribe(() => cur?.pane.update()),
  ];
  render();

  return () => {
    destroyed = true;
    for (const u of unsub) u();
    cur?.pane.destroy();
    cur = null;
    root.remove();
  };
}
