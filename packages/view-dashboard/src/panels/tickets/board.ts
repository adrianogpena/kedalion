import { ticketsStrings as S } from "../../strings/tickets";
import type { MenuItem, PanelCtx, PanelRenderer } from "../../types";
import { aliasDialog, addTicketDialog, ignoredDialog, trackDialog } from "./dialogs";
import { btn, chip, clear, fold, h, loadFolds } from "./dom";
import { byColumn, columnOf, effectiveAutoMove, EMPTY_LINK, recentlyAutoMoved, sortedTickets, prTone, type Link, type Ticket, type TicketArg, type TicketsData } from "./model";

type Layout = "board" | "list" | "progress" | "lanes" | "compact";

const LAYOUTS: readonly string[] = ["board", "list", "progress", "lanes", "compact"];

/** The reference setting is not on the client: a board whose tickets carry references has the field. */
const hasReference = (d: TicketsData): boolean => d.tickets.some((t) => !!t.reference);

const linkOf =(d: TicketsData, t: Ticket): Link => d.links?.[t.id] ?? EMPTY_LINK;

export function stagesEl(l: Link): HTMLElement {
  const s = l.stages;
  return h(
    "span",
    { class: "tk-stages", title: S.stagesTitle, "data-stages": "" },
    ...(["branch", "pr", "pods"] as const).map((k) => h("i", { "data-s": s[k] })),
    h("span", { class: "nc-sr" }, S.stagesLabel(s.branch, s.pr, s.pods)),
  );
}

export const panelRenderer: PanelRenderer = {
  kind: "tickets",
  mount(body, ctx) {
    body.classList.add("tk-body");
    let data: TicketsData | undefined;
    let folds: Record<string, boolean> = {};
    let dragId = "";
    const defaultAuto = (): boolean => ctx.config.autoMove !== false;
    const layout = (): Layout => (LAYOUTS.includes(String(ctx.config.layout)) ? (ctx.config.layout as Layout) : "board");
    const refresh = (): void => void ctx.refresh().catch(() => {});
    const act = (a: string, p?: unknown, s?: string): Promise<unknown> => ctx.act(a, p, s);
    const open = (t: Ticket): void => {
      if (data) ctx.openSide("ticket", { id: t.id, data } satisfies TicketArg);
    };
    const move = (id: string, status: string, index: number): void => {
      void act("move", { id, status, index }).then(refresh).catch(() => {});
    };

    const card = (t: Ticket, compact = false): HTMLElement => {
      const d = data!;
      const l = linkOf(d, t);
      const dr = d.drift?.[t.id];
      const jiraStatus = d.jira?.[t.key.toUpperCase()]?.status ?? "";
      const key = h("button", { type: "button", class: "tk-key nc-btn", "data-variant": "quiet", "data-size": "sm" }, t.key);
      const head = h("header", {}, key);
      if (t.aliases.length) head.append(h("span", { class: "tk-faint", title: S.aliases(t.aliases.join(", ")) }, `+${t.aliases.length}`));
      if (recentlyAutoMoved(t)) head.append(chip(S.autoMoved, "info"));
      head.append(h("span", { class: "tk-end" }, stagesEl(l)));
      const chips = h("div", { class: "tk-chips" });
      if (t.reference) chips.append(chip(`${S.refLabel} ${t.reference}`));
      for (const p of l.prs) chips.append(h("span", { class: "nc-chip", "data-tone": prTone(p), title: p.title, "data-pr": String(p.number) }, `#${p.number}`));
      const pods = l.autoPods.length + l.manualPods.length;
      if (pods) chips.append(chip(`${pods} pods`, l.stages.pods === "ok" ? "ok" : l.stages.pods === "fail" ? "crit" : "warn"));
      if (!effectiveAutoMove(t, defaultAuto())) chips.append(chip(S.manual));
      if (dr && !dr.muted) {
        const mute = btn("", { "data-variant": "quiet", "data-icon": "", "aria-label": S.hideDrift, "data-mute": t.id }, (e) => {
          e.stopPropagation();
          void act("set-jira-muted", { id: t.id, value: jiraStatus }).then(refresh).catch(() => {});
        });
        mute.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-x"/></svg>';
        chips.append(h("span", { class: "nc-chip", "data-tone": "warn", title: S.jiraDriftTitle(jiraStatus), "data-drift": dr.direction }, S.jiraDrift(dr.direction, dr.expected), mute));
      }
      const el = h("article", { class: "tk-card", draggable: "true", "data-ticket": t.id }, head, !compact && t.description && h("p", {}, t.description), chips);
      el.addEventListener("click", () => open(t));
      el.addEventListener("dragstart", (e) => {
        dragId = t.id;
        el.setAttribute("data-drag", "source");
        (e as DragEvent).dataTransfer?.setData("text/plain", t.id);
      });
      el.addEventListener("dragend", () => {
        dragId = "";
        el.removeAttribute("data-drag");
        for (const c of body.querySelectorAll("[data-drop]")) c.removeAttribute("data-drop");
      });
      return el;
    };

    const dropIndex = (col: HTMLElement, y: number): number => {
      let n = 0;
      for (const c of col.querySelectorAll<HTMLElement>("[data-ticket]")) {
        if (c.getAttribute("data-ticket") === dragId) continue;
        const r = c.getBoundingClientRect();
        if (r.top + r.height / 2 < y) n++;
      }
      return n;
    };

    const boardView = (d: TicketsData): HTMLElement => {
      const groups = byColumn(d);
      const root = h("div", { class: "tk-board" });
      for (const [col, list] of groups) {
        const sec = h("section", { class: "tk-col", "data-col": col }, h("h4", { class: "nc-label" }, h("span", {}, col), h("span", { class: "nc-board-n" }, String(list.length))), ...list.map((t) => card(t)));
        sec.addEventListener("dragover", (e) => {
          if (!dragId) return;
          e.preventDefault();
          sec.setAttribute("data-drop", "");
        });
        sec.addEventListener("dragleave", () => sec.removeAttribute("data-drop"));
        sec.addEventListener("drop", (e) => {
          e.preventDefault();
          sec.removeAttribute("data-drop");
          const id = dragId;
          if (!id) return;
          dragId = "";
          move(id, col, dropIndex(sec, (e as DragEvent).clientY || 0));
        });
        root.append(sec);
      }
      return root;
    };

    const rowView = (d: TicketsData, compact: boolean): HTMLElement =>
      h(
        "ul",
        { class: "nc-mrows" },
        ...sortedTickets(d.tickets).map((t) => {
          const dr = d.drift?.[t.id];
          const b = h("button", { type: "button", class: "nc-mrow", "data-ticket": t.id, ...(compact ? { "data-compact": "" } : {}) }, h("b", { class: "tk-mono" }, t.key), h("div", { class: "nc-mrow-main" }, !compact && h("span", { class: "nc-mrow-name" }, t.description)), dr && !dr.muted && chip(`Jira ${dr.direction}`, "warn"), stagesEl(linkOf(d, t)), chip(columnOf(t, d.statuses)));
          b.addEventListener("click", () => open(t));
          return h("li", {}, b);
        }),
      );

    const progressView = (d: TicketsData): HTMLElement =>
      h(
        "div",
        {},
        ...sortedTickets(d.tickets).map((t) => {
          const i = d.statuses.indexOf(columnOf(t, d.statuses));
          const row = h("div", { class: "tk-prog", "data-ticket": t.id }, h("b", { class: "tk-mono" }, t.key), h("div", { class: "tk-seg" }, ...d.statuses.map((c, j) => h("i", { title: c, ...(j <= i ? { "data-on": "" } : {}) }))), h("span", { class: "tk-faint" }, columnOf(t, d.statuses)));
          row.addEventListener("click", () => open(t));
          return row;
        }),
      );

    const lanesView = (d: TicketsData): HTMLElement => {
      const groups = byColumn(d);
      return h(
        "div",
        {},
        ...[...groups].map(([col, list]) =>
          h("div", { class: "tk-lane" }, h("h4", {}, col, " ", h("span", { class: "tk-faint" }, String(list.length))), h("div", { class: "tk-chips" }, ...(list.length ? list.map((t) => btn(t.key, { "data-ticket": t.id }, () => open(t))) : [h("span", { class: "tk-faint" }, "—")]))),
        ),
      );
    };

    const unlinkedView = (d: TicketsData): HTMLElement | undefined => {
      const ignored = new Set((d.ignored ?? []).map((k) => k.toUpperCase()));
      const shown = (d.unlinked ?? []).filter((u) => !ignored.has(u.key.toUpperCase()));
      if (!shown.length) return undefined;
      const rows = shown.map((u) =>
        h(
          "div",
          { class: "tk-unl-row", "data-unlinked": u.key },
          h("b", { class: "tk-mono" }, u.key),
          h("span", { class: "tk-faint" }, [...u.prs.map((p) => `${p.repo}#${p.number}`), ...u.pods.map((p) => p.name)].join(" · ")),
          h(
            "span",
            { class: "tk-end" },
            btn(S.addAsTicket, { "data-unl-add": u.key }, () => void act("add", { key: u.key }).then(refresh).catch(() => {})),
            btn(S.linkAsAlias, { "data-unl-alias": u.key }, () => aliasDialog(u.key, d.tickets, act, refresh)),
            btn(S.ignore, { "data-unl-ignore": u.key }, () => void act("ignore", { key: u.key }).then(refresh).catch(() => {})),
          ),
        ),
      );
      return h("div", { class: "tk-unl" }, fold("unlinked", S.unlinked(shown.length), folds, true, ...rows));
    };

    const render = (): void => {
      clear(body);
      if (!data) return;
      const d = data;
      if (d.prError) body.append(h("p", { class: "tk-note", role: "alert" }, S.prError));
      body.append(
        h(
          "div",
          { class: "tk-bar" },
          btn(S.add, { "data-add": "" }, () => addTicketDialog(act, hasReference(d), refresh)),
          d.ignored?.length ? h("span", { class: "tk-end" }, btn(S.ignored(d.ignored.length), { "data-variant": "quiet", "data-ignored": "" }, () => ignoredDialog(d.ignored, act, refresh))) : false,
        ),
      );
      const scroll = h("div", { class: "tk-scroll" });
      if (!d.tickets.length) scroll.append(h("div", { class: "tk-hint" }, h("b", {}, S.empty), h("span", { class: "tk-faint" }, S.emptyHint)));
      else {
        const l = layout();
        scroll.append(l === "board" ? boardView(d) : l === "list" || l === "compact" ? rowView(d, l === "compact") : l === "progress" ? progressView(d) : lanesView(d));
      }
      const unl = unlinkedView(d);
      if (unl) scroll.append(unl);
      body.append(scroll);
      ctx.setCount(d.tickets.length);
    };

    void loadFolds().then((f) => {
      folds = f;
      render();
    });

    return {
      update(next) {
        if (next === undefined || next === null) return;
        data = next as TicketsData;
        render();
      },
      menu(): MenuItem[] {
        const d = data;
        return [
          { id: "tk-add", label: S.add, run: () => addTicketDialog(act, d ? hasReference(d) : false, refresh) },
          { id: "tk-track", label: S.trackTitle, run: () => trackDialog(act, refresh) },
          ...(d?.ignored?.length ? [{ id: "tk-ignored", label: S.ignored(d.ignored.length), run: () => ignoredDialog(d.ignored, act, refresh) }] : []),
          { id: "tk-auto-on", label: S.autoMoveOn, run: () => void act("set-auto-move-all", { value: true }).then(refresh).catch(() => {}) },
          { id: "tk-auto-off", label: S.autoMoveOff, run: () => void act("set-auto-move-all", { value: false }).then(refresh).catch(() => {}) },
        ];
      },
      destroy() {
        clear(body);
      },
    };
  },
};

export type { PanelCtx };
