import { ask } from "../../../../ui/src/core/services";
import { dashboardFeedsDailyStrings as S } from "@kedalion/strings";
import type { PanelRenderer } from "../../types";
import { button, cfgStr, h, hint, isObj } from "../feeds/dom";
import { actor, noticeLine } from "./act";

export interface TodoItem {
  id: string;
  text: string;
  done: boolean;
  due?: string;
  priority?: 2 | 3 | 4;
  project?: string;
  labels?: string[];
}
export interface TodoData {
  items: TodoItem[];
  remote: boolean;
}

const isTodo = (v: unknown): v is TodoData => isObj(v) && Array.isArray(v.items) && typeof v.remote === "boolean";

/** `p1` for priority 4 down to `p3` for 2. */
export const priorityLabel = (p: number): string => `p${5 - p}`;

export const todoPanel: PanelRenderer = {
  kind: "todo",
  mount(body, ctx) {
    let data: TodoData | undefined;
    let editing: string | undefined;
    const note = noticeLine();
    const run = actor(ctx, isTodo, (d) => {
      data = d;
      draw();
    }, note.show);

    const form = h("form", { class: "fd-form" });
    const input = h("input", { class: "nc-input", name: "text", maxlength: 200, "aria-label": S.todoAdd, autocomplete: "off", placeholder: S.todoAddPlaceholder });
    const clear = button(S.todoClearDone, () => void run("clear-done", {}));
    form.append(input, button(S.todoAdd, () => {}, { primary: true, type: "submit" }), clear);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      void run("add", { text });
    });

    const foot = h("div", { class: "fd-foot" });
    const list = h("div", {});

    function row(t: TodoItem, remote: boolean): HTMLElement {
      const check = h("input", { type: "checkbox", "data-act": "todo-toggle", "aria-label": S.todoDone });
      check.checked = t.done;
      check.addEventListener("change", () => void run("toggle", { id: t.id, done: t.done }));
      let title: HTMLElement;
      if (editing === t.id) {
        title = h("form", { class: "fd-title" });
        const inp = h("input", { class: "nc-input", maxlength: 200, "aria-label": S.todoEdit, value: t.text });
        title.append(inp);
        title.addEventListener("submit", (e) => {
          e.preventDefault();
          const text = inp.value.trim();
          editing = undefined;
          if (text && text !== t.text) void run("edit", { id: t.id, text });
          draw();
        });
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Escape") {
            editing = undefined;
            draw();
          }
        });
        queueMicrotask(() => inp.focus());
      } else {
        title = h("span", { class: `fd-title${t.done ? " is-done" : ""}`, "data-act": "todo-edit", title: S.todoEdit }, t.text);
        title.addEventListener("dblclick", () => {
          editing = t.id;
          draw();
        });
      }
      const del = h("button", { type: "button", class: "fd-x", "data-act": "todo-del", title: S.todoDelete, "aria-label": S.todoDelete }, "×");
      del.addEventListener("click", () => {
        if (!remote) return void run("remove", { id: t.id });
        void ask.confirm({ title: S.todoRemoveTitle, message: S.todoConfirmRemove, ok: S.todoDelete, danger: true }).then((a) => {
          if (a.ok) void run("remove", { id: t.id });
        });
      });
      return h(
        "li",
        { class: "fd-row" },
        check,
        title,
        remote
          ? h(
              "span",
              { class: "fd-end" },
              t.due ? h("span", {}, t.due) : null,
              t.priority && t.priority >= 2 ? h("span", { class: "fd-chip", "data-t": t.priority === 4 ? "crit" : "warn" }, priorityLabel(t.priority)) : null,
              t.project ? h("span", { class: "fd-chip" }, t.project) : null,
            )
          : null,
        del,
      );
    }

    function draw(): void {
      const remote = data?.remote ?? false;
      input.placeholder = remote ? S.todoAddPlaceholderRemote : S.todoAddPlaceholder;
      clear.hidden = remote;
      foot.hidden = !remote;
      foot.textContent = remote ? S.todoRemote(cfgStr(ctx.config, "filter")) : "";
      const items = data?.items ?? [];
      list.replaceChildren(...(items.length ? [h("ul", { class: "fd-rows" }, ...items.map((t) => row(t, remote)))] : data ? [hint(S.todoEmpty)] : []));
    }
    body.replaceChildren(form, foot, list, note.el);
    draw();

    return {
      update(d) {
        if (isTodo(d)) data = d;
        draw();
      },
      destroy: () => body.replaceChildren(),
    };
  },
};
