import { effect } from "../../../ui/src/core/signal";
import type { AgentsCtx } from "../ctx";
import { agentsActionsStrings as S } from "@kedalion/strings";

import { parseRowId } from "./model";
import { sessionActions } from "./session";

/** The batch bar: `{n} selected`, Stop, Archive (Unarchive when all are archived), Delete, Clear over `ctx.selection`. */
export function mountBatchBar(el: HTMLElement, ctx: AgentsCtx): () => void {
  const actions = sessionActions(ctx);
  const bar = document.createElement("div");
  bar.className = "nc-scards-batch ag-batch";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", S.batchLabel);
  bar.hidden = true;
  el.append(bar);

  const button = (label: string, onClick: () => void, danger = false): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "nc-btn";
    b.setAttribute("data-size", "sm");
    if (danger) b.setAttribute("data-variant", "danger");
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  };

  const stop = effect(() => {
    const known = new Map(ctx.store.sessions.get().map((s) => [s.id, s]));
    const focus = ctx.focus.get();
    const sel = ctx.selection.get();
    const open = focus?.kind === "session" ? focus.id : focus?.kind === "insight" ? focus.sessionId : undefined;
    const lone = sel.length === 1 && open === sel[0];
    const ids = lone ? [] : sel.filter((id) => parseRowId(id).kind === "session" && known.has(id));
    bar.hidden = ids.length === 0;
    if (!ids.length) {
      bar.replaceChildren();
      return;
    }
    const unarchive = ids.every((id) => known.get(id)?.archived);
    const count = document.createElement("span");
    count.className = "nc-scards-count ag-batch-count";
    const num = document.createElement("output");
    num.textContent = String(ids.length);
    count.append(num, S.batchSelected(ids.length).replace(/^\d+/, ""));
    bar.replaceChildren(
      count,
      button(S.batchStop, () => void actions.run("batchStop", ids)),
      button(unarchive ? S.batchUnarchive : S.batchArchive, () => void actions.run("batchArchive", ids)),
      button(S.batchDelete, () => void actions.run("batchDelete", ids), true),
      button(S.batchClear, () => ctx.selection.set([])),
    );
  });

  return () => {
    stop();
    bar.remove();
  };
}
