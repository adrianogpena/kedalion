import { onTopic } from "../../../../ui/src/core/socket";
import { calendarMiscStrings as S } from "../../strings/calendar-misc";
import type { PanelRenderer, SideRenderer } from "../../types";
import { num } from "./cfg";
import { h, hint, pad2 } from "./dom";

/** A `toast` topic payload (the core log entry). */
export interface LogEntry {
  id: string;
  view: string;
  title: string;
  body: string;
  path?: string;
  url?: string;
  scope?: string;
  muted: boolean;
  time: number | string;
}

const TOPIC_MAX = 200;

export const isEntry = (v: unknown): v is LogEntry => typeof v === "object" && v !== null && typeof (v as LogEntry).id === "string";

/** The log after a push: the topic's initial value is the whole list (newest first), later pushes are single entries put on top. */
export function applyToast(log: readonly LogEntry[], data: unknown): LogEntry[] {
  if (Array.isArray(data)) return data.filter(isEntry).slice(0, TOPIC_MAX);
  if (isEntry(data)) return [data, ...log.filter((e) => e.id !== data.id)].slice(0, TOPIC_MAX);
  return [...log];
}

export function timeText(t: number | string): string {
  if (typeof t === "string") return t;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? "" : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function renderLog(log: readonly LogEntry[], max: number, open: (e: LogEntry) => void, selected?: string): HTMLElement {
  const shown = log.slice(0, max);
  if (!shown.length) return hint(S.logEmpty);
  return h(
    "ul",
    { class: "cm-rows" },
    ...shown.map((e) => {
      const row = h(
        "button",
        { type: "button", class: "cm-row cm-logrow", "data-id": e.id, "aria-current": selected === e.id ? "true" : null },
        h("i", { class: "cm-dot", "data-t": e.muted ? null : "info" }),
        h("div", { class: "cm-main" }, h("b", { class: "cm-trunc" }, e.title), h("small", { class: "cm-faint cm-trunc" }, e.body)),
        e.muted ? h("span", { class: "cm-chip" }, S.muted) : null,
        h("span", { class: "cm-end cm-faint" }, `${e.view} · ${timeText(e.time)}`),
      );
      row.addEventListener("click", () => open(e));
      return h("li", {}, row);
    }),
  );
}

export function createLogPanel(subscribe: (topic: string, fn: (data: unknown) => void) => () => void = onTopic): PanelRenderer {
  return {
    kind: "notification-log",
    mount(body, ctx) {
      let log: LogEntry[] = [];
      let selected: string | undefined;
      const draw = (): void =>
        body.replaceChildren(
          renderLog(
            log,
            num(ctx.config, "max", 20),
            (e) => {
              selected = e.id;
              ctx.openSide("toast", e);
              draw();
            },
            selected,
          ),
        );
      const off = subscribe("toast", (data) => {
        log = applyToast(log, data);
        draw();
      });
      draw();
      return {
        update: draw,
        destroy() {
          off();
          body.replaceChildren();
        },
      };
    },
  };
}

export const toastSide: SideRenderer = {
  type: "toast",
  mount(el, arg, ctx) {
    if (!isEntry(arg)) {
      el.replaceChildren(hint(S.logGone));
      return { destroy: () => el.replaceChildren() };
    }
    ctx.setTitle(arg.title);
    const scope = arg.scope || "view:dashboard";
    const root = h(
      "div",
      {},
      h("div", { class: "cm-sec" }, h("b", {}, arg.title), h("span", { class: "cm-faint" }, `${arg.view} · ${timeText(arg.time)}${arg.muted ? ` · ${S.logMutedNote}` : ""}`)),
      h("div", { class: "cm-sec" }, h("p", { class: "cm-body" }, arg.body)),
      arg.path ? h("div", { class: "cm-sec" }, h("code", { "data-path": arg.path }, arg.path)) : null,
      arg.url
        ? h("div", { class: "cm-sec", "data-link-scope": scope }, h("a", { href: arg.url }, arg.url), h("small", { class: "cm-faint" }, S.logOpensWith(scope)))
        : null,
    );
    el.replaceChildren(root);
    return { destroy: () => el.replaceChildren() };
  },
};
