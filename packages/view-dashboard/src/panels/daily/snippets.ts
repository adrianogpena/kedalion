import { notify } from "../../../../ui/src/core/services";
import { dashboardFeedsDailyStrings as S } from "@kedalion/strings";
import type { PanelRenderer } from "../../types";
import { button, h, hint, isObj } from "../feeds/dom";
import { actor, noticeLine } from "./act";

export interface Snippet {
  id: string;
  label: string;
  text: string;
}
export interface SnippetData {
  items: Snippet[];
}

const isSnippets = (v: unknown): v is SnippetData => isObj(v) && Array.isArray(v.items);

export const snippetsPanel: PanelRenderer = {
  kind: "snippets",
  mount(body, ctx) {
    let data: SnippetData | undefined;
    let editing: string | undefined;
    const note = noticeLine();
    const run = actor(ctx, isSnippets, (d) => {
      data = d;
      draw();
    }, note.show);

    const label = h("input", { class: "nc-input", name: "label", maxlength: 40, placeholder: S.snippetLabel, "aria-label": S.snippetLabel, autocomplete: "off" });
    const text = h("textarea", { class: "nc-input", name: "text", maxlength: 2000, rows: 2, placeholder: S.snippetText, "aria-label": S.snippetText });
    const form = h("form", { class: "fd-form fd-form-col" }, label, text, button(S.snippetAdd, () => {}, { primary: true, type: "submit" }));
    form.style.display = "none";
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!label.value.trim() || !text.value.trim()) return;
      form.style.display = "none";
      const payload = { label: label.value.trim(), text: text.value };
      label.value = text.value = "";
      void run("add", payload);
    });

    const content = h("div", {});

    async function copy(s: Snippet): Promise<void> {
      try {
        await navigator.clipboard.writeText(s.text);
        notify.notice(S.snippetCopied);
      } catch (e) {
        note.show(e instanceof Error ? e.message : String(e));
      }
    }

    function editRow(s: Snippet): HTMLElement {
      const l = h("input", { class: "nc-input", maxlength: 40, "aria-label": S.snippetLabel, value: s.label });
      const t = h("textarea", { class: "nc-input", maxlength: 2000, rows: 3, "aria-label": S.snippetText }, s.text);
      const f = h("form", { class: "fd-form fd-form-col fd-editrow" }, l, t, h("div", { class: "fd-form" }, button(S.snippetSave, () => {}, { primary: true, type: "submit" }), button(S.snippetCancel, () => {
        editing = undefined;
        draw();
      })));
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        editing = undefined;
        if (l.value.trim() && t.value.trim()) void run("edit", { id: s.id, label: l.value.trim(), text: t.value });
        draw();
      });
      return f;
    }

    function row(s: Snippet): HTMLElement {
      if (editing === s.id) return h("li", {}, editRow(s));
      const main = h("div", { class: "fd-row fd-click", "data-act": "sn-copy", title: S.snippetCopyTitle, role: "button", tabindex: 0 }, h("b", {}, s.label), h("span", { class: "fd-title fd-faint fd-mono" }, s.text.split("\n")[0] ?? ""));
      main.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("[data-sub]")) return;
        void copy(s);
      });
      main.addEventListener("keydown", (e) => {
        if (e.target !== main || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        void copy(s);
      });
      const edit = h("button", { type: "button", class: "fd-x", "data-sub": "", "data-act": "sn-edit", title: S.snippetEdit, "aria-label": S.snippetEdit }, "✎");
      edit.addEventListener("click", () => {
        editing = s.id;
        draw();
      });
      const rm = h("button", { type: "button", class: "fd-x", "data-sub": "", "data-act": "sn-remove", title: S.snippetRemove, "aria-label": S.snippetRemove }, "×");
      rm.addEventListener("click", () => void run("remove", { id: s.id }));
      main.append(edit, rm);
      return h("li", {}, main);
    }

    function draw(): void {
      const items = data?.items ?? [];
      content.replaceChildren(...(items.length ? [h("ul", { class: "fd-rows" }, ...items.map(row))] : data ? [hint(S.snippetsEmpty)] : []));
    }
    body.replaceChildren(form, content, note.el);
    draw();

    return {
      update(d) {
        if (isSnippets(d)) data = d;
        draw();
      },
      headerActions: () => [
        { id: "sn-new", label: S.snippetLabel, icon: "plus", run: () => {
            form.style.display = form.style.display === "none" ? "" : "none";
            if (form.style.display === "") label.focus();
          },
        },
      ],
      destroy: () => body.replaceChildren(),
    };
  },
};
