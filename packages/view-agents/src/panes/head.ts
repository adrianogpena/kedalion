import type { AgentSessionView } from "@kedalion/contract/agents";
import { setting } from "../../../ui/src/core/config";
import type { AgentsCtx } from "../ctx";
import { agentsPanesStrings as S } from "@kedalion/strings";
import { badge, button, h } from "./dom";
import { gitText, statusLabel, statusTone } from "./model";
import type { PaneParts } from "./types";

export type HeadAction = "stop" | "restart" | "copyResponse" | "start" | "trajectory";

const LABELS: Record<HeadAction, string> = {
  stop: S.stop,
  restart: S.restart,
  copyResponse: S.copyResponse,
  start: S.start,
  trajectory: S.trajectory,
};

export function gitBadge(ctx: AgentsCtx, s: AgentSessionView | undefined): HTMLElement | null {
  if (!s?.cwd || setting<boolean | undefined>("agents.gitStatus") === false) return null;
  const text = gitText(ctx.store.git.get()[s.cwd]);
  if (!text) return null;
  return badge(text, "quiet", null, S.gitTitle);
}

export interface Head {
  el: HTMLElement;
  update(s: AgentSessionView | undefined, actions: HeadAction[], opts?: { git?: boolean }): void;
}

/** Session head (nocturne session-head): title, status badge, git badge and the action buttons. */
export function createHead(ctx: AgentsCtx, parts: PaneParts, id: string): Head {
  const el = h("header", "nc-shead ag-head");
  const run = (action: string): void => {
    parts
      .headActions([id])
      .find((i) => i.id === action)
      ?.run();
  };

  function update(s: AgentSessionView | undefined, actions: HeadAction[], opts: { git?: boolean } = {}): void {
    el.replaceChildren();
    const title = h("h2", "nc-shead-title", { title: S.rename }, s?.displayName ?? id);
    title.addEventListener("dblclick", () => run("rename"));
    el.append(title);
    if (s) {
      const t = statusTone(s);
      el.append(badge(statusLabel(s), t.variant, t.tone));
      if (opts.git !== false) {
        const g = gitBadge(ctx, s);
        if (g) el.append(g);
      }
    }
    const box = h("div", "nc-shead-actions");
    for (const a of actions) {
      if (a === "trajectory") {
        box.append(button({ label: LABELS[a], title: S.trajectoryTitle, act: a, onClick: () => ctx.open({ kind: "insight", tab: "trajectory", sessionId: id }) }));
        continue;
      }
      const item = parts.headActions([id]).find((i) => i.id === a);
      const spec = { label: LABELS[a], act: a, onClick: () => run(a), disabled: item?.disabled === true };
      box.append(button(a === "stop" ? { ...spec, variant: "danger" } : a === "start" ? { ...spec, variant: "primary", title: S.startTitle } : spec));
    }
    el.append(box);
  }

  return { el, update };
}
