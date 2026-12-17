import type { AgentSessionView } from "@kedalion/contract/agents";
import { go } from "../../../ui/src/core/router";
import { ask, notify } from "../../../ui/src/core/services";
import { noAccounts, PROJECTS_CHANGED } from "../actions/model";
import type { AgentsCtx } from "../ctx";
import { agentsPanesStrings as S } from "@kedalion/strings";

import "../css/panes.css";
import { focusList } from "../sidebar/commands";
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
  // Sessions whose terminal exited while the store still lists them live; kept out of the live view until the store says stopped.
  const exited = new Set<string>();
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
    if (!s?.live) exited.delete(id);
    if (s?.live && !exited.has(id)) closed.delete(id);
    const staying = cur && cur.sessionId === id && "ended" in cur.pane && !closed.has(id) ? (cur.pane as Pane & { ended(): boolean }) : null;
    const prepared = staying && !staying.ended() ? undefined : parts.takePrepared?.(id);
    if (prepared) {
      closed.delete(id);
      exited.delete(id);
    }
    let variant: SessionVariant | "missing" = s ? variantOf(s) : "missing";
    if (prepared || (staying && !closed.has(id))) variant = "live";
    else if (exited.has(id) && variant === "live") variant = "stopped";
    const key = paneKey({ kind: "session", id }, variant);
    if (cur && cur.key === key && !prepared) {
      cur.pane.update();
      return;
    }
    const env = { ctx, parts, id, session: () => sessionOf(id), prepared, onClosed: () => { closed.add(id); render(); }, onEnded: () => {
      const a = document.activeElement;
      const hadFocus = !a || a === document.body || root.contains(a);
      closed.add(id);
      exited.add(id);
      render();
      if (hadFocus && !destroyed) focusList(ctx);
    } };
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

  const emptyButton = (label: string, run: () => void): HTMLElement => {
    const b = h("button", "nc-btn");
    b.type = "button";
    b.dataset.variant = "primary";
    b.textContent = label;
    b.addEventListener("click", run);
    return b;
  };

  const addProject = async (): Promise<void> => {
    const path = await ask.file({ mode: "folder", title: S.addProjectTitle, nameLabel: S.projectNameOptional });
    if (!path) return;
    try {
      const r = await ctx.call("projects.add", { path });
      if (!("error" in r)) {
        window.dispatchEvent(new Event(PROJECTS_CHANGED));
        return;
      }
    } catch {
      // the same message
    }
    notify.errorBar("agents", S.addProjectFailed);
  };

  function render(): void {
    if (destroyed) return;
    const t = ctx.focus.get();
    if (!t) {
      if (cur?.key === "none") return;
      mountInto("none", (box) => {
        let alive = true;
        const show = (title: string, text: string, button?: HTMLElement): void => box.replaceChildren(emptyState(title, text, button));
        const check = (): void => {
          Promise.all([ctx.call("accounts.list", {}), ctx.call("projects.list", {})]).then(
            ([a, p]) => {
              if (!alive) return;
              if (noAccounts(a.accounts)) show(S.noAccountTitle, S.noAccountText, emptyButton(S.addAccount, () => go("settings", { page: "agents.accounts" })));
              else if (p.projects.length === 0) show(S.noProjectsTitle, S.noProjectsText, emptyButton(S.addProject, () => void addProject()));
              else show(S.selectTitle, S.selectText);
            },
            () => {},
          );
        };
        show(S.selectTitle, S.selectText);
        check();
        window.addEventListener(PROJECTS_CHANGED, check);
        return {
          update() {},
          destroy: () => {
            alive = false;
            window.removeEventListener(PROJECTS_CHANGED, check);
            box.replaceChildren();
          },
        };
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
        return mountInto(key, (box) => mountProject(box, ctx, t.key));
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
