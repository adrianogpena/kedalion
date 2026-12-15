import { dashboardFeedsDailyStrings as S } from "@kedalion/strings";
import type { PanelRenderer } from "../../types";
import { button, h, hint, isObj } from "../feeds/dom";
import { actor, noticeLine } from "./act";

export interface MeetingPerson {
  name: string;
  spoken: boolean;
}
export interface MeetingData {
  people: MeetingPerson[];
}

const isMeeting = (v: unknown): v is MeetingData =>
  isObj(v) && Array.isArray(v.people) && v.people.every((p) => isObj(p) && typeof p.name === "string");

export const sortPeople = (people: readonly MeetingPerson[]): MeetingPerson[] =>
  [...people].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

export const meetingPanel: PanelRenderer = {
  kind: "meeting",
  mount(body, ctx) {
    let data: MeetingData | undefined;
    let editing: string | undefined;
    const note = noticeLine();
    const run = actor(ctx, isMeeting, (d) => {
      data = d;
      draw();
    }, note.show);

    const form = h("form", { class: "fd-form" });
    form.style.display = "none";
    const input = h("input", { class: "nc-input", name: "name", maxlength: 60, placeholder: S.meetingAddPlaceholder, "aria-label": S.meetingAddPlaceholder, autocomplete: "off" });
    form.append(input, button(S.meetingAdd, () => {}, { primary: true, type: "submit" }), button(S.meetingReset, () => void run("reset", {}), { title: S.meetingResetTitle }));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      input.value = "";
      form.style.display = "none";
      void run("add", { name });
    });

    const list = h("div", { class: "fd-chips", role: "group", "aria-label": S.meetingNames });

    function chip(p: MeetingPerson): HTMLElement {
      if (editing === p.name) {
        const f = h("form", { class: "fd-chip-edit" });
        const inp = h("input", { class: "nc-input", maxlength: 60, "aria-label": S.meetingRenamePrompt, value: p.name });
        f.append(inp);
        f.addEventListener("submit", (e) => {
          e.preventDefault();
          const to = inp.value.trim();
          editing = undefined;
          if (to && to !== p.name) void run("rename", { from: p.name, to });
          draw();
        });
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Escape") {
            editing = undefined;
            draw();
          }
        });
        queueMicrotask(() => inp.focus());
        return f;
      }
      const c = h("div", { class: `fd-chip${p.spoken ? " is-spoken" : ""}`, role: "button", tabindex: 0, "aria-pressed": p.spoken, "data-act": "mt-toggle", "data-name": p.name, title: p.name }, h("i", { class: "fd-dot", "data-ok": p.spoken ? "" : null }), h("span", {}, p.name));
      c.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("[data-act-sub]")) return;
        void run("toggle", { name: p.name });
      });
      c.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          void run("toggle", { name: p.name });
        }
      });
      c.addEventListener("dblclick", () => {
        editing = p.name;
        draw();
      });
      const rm = h("button", { type: "button", class: "fd-x", "data-act-sub": "", "data-act": "mt-remove", title: S.meetingRemove, "aria-label": S.meetingRemove }, "×");
      rm.addEventListener("click", () => void run("remove", { name: p.name }));
      c.append(rm);
      return c;
    }

    function draw(): void {
      const people = data ? sortPeople(data.people) : [];
      list.replaceChildren(...people.map(chip));
      content.replaceChildren(...(people.length ? [list] : data ? [hint(S.meetingEmpty)] : []));
    }
    const content = h("div", {});
    body.replaceChildren(form, content, note.el);
    draw();

    return {
      update(d) {
        if (isMeeting(d)) data = d;
        draw();
      },
      headerActions: () => [
        { id: "mt-new", label: S.meetingAddPlaceholder, icon: "plus", run: () => {
            form.style.display = form.style.display === "none" ? "" : "none";
            if (form.style.display === "") input.focus();
          },
        },
        { id: "mt-reset", label: S.meetingResetTitle, icon: "refresh", run: () => void run("reset", {}) },
      ],
      menu: () => [{ id: "mt-reset", label: S.meetingReset, run: () => void run("reset", {}) }],
      destroy: () => body.replaceChildren(),
    };
  },
};
