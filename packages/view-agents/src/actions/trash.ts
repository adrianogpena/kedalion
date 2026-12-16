import { undoStack } from "./undo-stack";
import type { TrashEntry } from "@kedalion/contract/agents";
import { setting } from "../../../ui/src/core/config";
import { ask, notify } from "../../../ui/src/core/services";
import type { AgentsCtx } from "../ctx";
import { agentsActionsStrings as S } from "@kedalion/strings";
import { ERROR_KEY } from "./session";
import { restoreRefusal, trashAge } from "./model";

const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const errText = (e: unknown): string => (e instanceof Error && e.message ? e.message : S.trashLoadFailed);

/** The Trash pane: deleted sessions newest first, click or Enter restores, "Empty trash" asks first. */
export function mountTrash(el: HTMLElement, ctx: AgentsCtx): () => void {
  const root = mk("section", "ag-trash");
  root.setAttribute("aria-label", S.trashTitle);
  el.append(root);
  let disposed = false;
  let entries: TrashEntry[] | undefined;
  let error: string | undefined;

  const render = (): void => {
    if (disposed) return;
    const head = mk("header", "ag-trash-head");
    const title = mk("h2", "ag-trash-title", S.trashTitle);
    const days = setting<number>("agents.trashRetentionDays");
    const hint = mk("small", "ag-trash-hint", S.trashHint(typeof days === "number" ? days : 30));
    const empty = mk("button", "nc-btn ag-trash-empty", S.trashEmptyButton);
    empty.type = "button";
    empty.setAttribute("data-variant", "danger");
    empty.disabled = !entries || entries.length === 0;
    empty.addEventListener("click", () => void emptyTrash());
    head.append(title, hint, empty);
    root.replaceChildren(head);

    if (error !== undefined) {
      const bar = mk("div", "ag-trash-error", error);
      bar.setAttribute("role", "alert");
      const retry = mk("button", "nc-btn", S.trashRetry);
      retry.type = "button";
      retry.addEventListener("click", () => void load());
      bar.append(retry);
      root.append(bar);
      return;
    }
    if (!entries) {
      const l = mk("p", "ag-trash-loading", S.trashLoading);
      l.setAttribute("aria-busy", "true");
      root.append(l);
      return;
    }
    if (entries.length === 0) {
      root.append(mk("p", "ag-trash-none", S.trashEmpty));
      return;
    }
    const list = mk("div", "ag-trash-list");
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", S.trashTitle);
    const now = Date.now();
    for (const e of entries) {
      const name = e.title || S.trashUntitled;
      const age = trashAge(e.trashedAt, now);
      const row = mk("button", "ag-trash-row");
      row.type = "button";
      row.title = e.originalPath;
      row.setAttribute("aria-label", S.trashRow(name, age));
      row.append(mk("span", "ag-trash-name", name), mk("span", "ag-trash-age", age));
      row.addEventListener("click", () => void restore(e));
      list.append(row);
    }
    list.addEventListener("keydown", (ev) => {
      if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
      const rows = [...list.querySelectorAll<HTMLButtonElement>(".ag-trash-row")];
      const i = rows.indexOf(document.activeElement as HTMLButtonElement);
      const n = ev.key === "ArrowDown" ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1);
      rows[n]?.focus();
      ev.preventDefault();
    });
    root.append(list);
  };

  async function load(): Promise<void> {
    entries = undefined;
    error = undefined;
    render();
    try {
      const r = await ctx.call("trash.list", {});
      if (disposed) return;
      entries = [...r.entries].sort((a, b) => b.trashedAt - a.trashedAt);
    } catch (e) {
      if (disposed) return;
      error = errText(e);
    }
    render();
  }

  async function restore(e: TrashEntry): Promise<void> {
    notify.errorBar(ERROR_KEY, undefined);
    try {
      const r = await ctx.call("trash.restore", { id: e.id });
      if (r.ok !== true) {
        notify.notice(restoreRefusal((r as { error: string }).error));
        return;
      }
      undoStack.remove(r.id);
      notify.notice(S.trashRestored(r.title || e.title || e.id));
      ctx.open({ kind: "session", id: r.id });
    } catch (err) {
      notify.errorBar(ERROR_KEY, errText(err));
    }
  }

  async function emptyTrash(): Promise<void> {
    if (!entries || entries.length === 0) return;
    const c = await ask.confirm({ title: S.trashEmptyTitle, message: S.trashEmptyConfirm(entries.length), ok: S.trashEmptyOk, danger: true });
    if (!c.ok) return;
    notify.errorBar(ERROR_KEY, undefined);
    try {
      const r = await ctx.call("trash.empty", {});
      notify.notice(S.trashEmptied(r.count));
      await load();
    } catch (err) {
      notify.errorBar(ERROR_KEY, errText(err));
    }
  }

  void load();
  return () => {
    disposed = true;
    root.remove();
  };
}
