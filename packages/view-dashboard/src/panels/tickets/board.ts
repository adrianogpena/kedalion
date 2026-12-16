import { dashboardTicketsStrings as S } from "@kedalion/strings";
import type { MenuItem, PanelCtx, PanelRenderer } from "../../types";
import type { PodSideArg } from "../ops/pod-side";
import { aliasDialog, addTicketDialog, clearColumnDialog, ignoredDialog, referenceSetting, trackDialog } from "./dialogs";
import { btn, chip, clear, fold, h, iconChip, loadFolds, saveFold } from "./dom";
import { byColumn, columnOf, EMPTY_LINK, moveLocal, recentlyAutoMoved, removeLocal, sortedTickets, prTone, type Link, type Ticket, type TicketArg, type TicketsData } from "./model";

type Layout = "board" | "list" | "progress" | "lanes" | "compact" | "columns";

const LAYOUTS: readonly string[] = ["board", "list", "progress", "lanes", "compact", "columns"];

const linkOf =(d: TicketsData, t: Ticket): Link => d.links?.[t.id] ?? EMPTY_LINK;

export function stagesEl(l: Link): HTMLElement {
  const s = l.stages;
  return h(
    "span",
    { class: "nc-tstages", title: S.stagesTitle, "data-stages": "" },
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
    const layout = (): Layout => (LAYOUTS.includes(String(ctx.config.layout)) ? (ctx.config.layout as Layout) : "columns");
    const refresh = (): void => void ctx.refresh().catch(() => {});
    const act = (a: string, p?: unknown, s?: string): Promise<unknown> => ctx.act(a, p, s);
    const open = (t: Ticket): void => {
      if (data) ctx.openSide("ticket", { id: t.id, data } satisfies TicketArg);
    };
    const move = (id: string, status: string, index: number): void => {
      if (data) {
        moveLocal(data, id, status, index);
        render();
      }
      void act("move", { id, status, index }).then(refresh, refresh);
    };

    const card = (t: Ticket, compact = false): HTMLElement => {
      const d = data!;
      const l = linkOf(d, t);
      const dr = d.drift?.[t.id];
      const jiraStatus = d.jira?.[t.key.toUpperCase()]?.status ?? "";
      const key = h("button", { type: "button", class: "nc-tcard-key" }, t.key);
      const head = h("header", {}, key);
      if (t.aliases.length) head.append(h("span", { class: "tk-faint", title: S.aliases(t.aliases.join(", ")) }, `+${t.aliases.length}`));
      if (recentlyAutoMoved(t)) head.append(chip(S.autoMoved, "info"));
      head.append(h("span", { class: "tk-end" }, stagesEl(l)));
      const chips = h("div", { class: "nc-tcard-chips" });
      if (t.reference) chips.append(chip(`${referenceSetting().label} ${t.reference}`));
      const clickable = (c: HTMLElement, run: () => void): HTMLElement => {
        c.setAttribute("role", "button");
        c.tabIndex = 0;
        c.addEventListener("click", (e) => {
          e.stopPropagation();
          run();
        });
        c.addEventListener("keydown", (e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          run();
        });
        return c;
      };
      for (const p of l.prs.filter((x) => x.state === "open")) {
        chips.append(clickable(iconChip("pr", `#${p.number}`, prTone(p), { title: p.title, "data-pr": String(p.number) }), () => ctx.openSide("pr", { repo: `${p.owner}/${p.repo}`, number: p.number, basic: { title: p.title, url: p.url, state: p.state, draft: p.draft, branch: p.branch, checks: p.checks.state } })));
      }
      const allPods = [...l.autoPods, ...l.manualPods];
      const pods = allPods.length;
      if (pods) {
        const podChip = iconChip("box", String(pods), l.stages.pods === "ok" ? "ok" : l.stages.pods === "fail" ? "crit" : "warn", { title: `${pods} pods`, "data-pods": "" });
        const only = pods === 1 ? allPods[0]! : undefined;
        chips.append(
          clickable(podChip, () => {
            if (!only) return open(t);
            const arg: PodSideArg = {
              context: only.context,
              namespace: only.namespace,
              pod: only.name,
              status: only.status,
              tone: only.healthy ? "ok" : "warn",
              stream: (payload, onLine, signal) => ctx.stream("logs", payload, onLine, signal, "pods"),
            };
            ctx.openSide("pod", arg);
          }),
        );
      }
      if (dr && !dr.muted) {
        const mute = btn("", { "data-variant": "quiet", "data-icon": "", "aria-label": S.hideDrift, "data-mute": t.id }, (e) => {
          e.stopPropagation();
          void act("set-jira-muted", { id: t.id, value: jiraStatus }).then(refresh).catch(() => {});
        });
        mute.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-x"/></svg>';
        chips.append(h("span", { class: "nc-chip nc-tone-warn", title: S.jiraDriftTitle(jiraStatus), "data-drift": dr.direction }, S.jiraDrift(dr.direction, dr.expected), mute));
      }
      const el = h("article", { class: "nc-tcard", draggable: "true", "data-ticket": t.id }, head, !compact && t.description && h("p", {}, t.description), chips);
      el.addEventListener("click", () => open(t));
      el.addEventListener("dragstart", (e) => {
        dragId = t.id;
        el.setAttribute("data-dragging", "");
        (e as DragEvent).dataTransfer?.setData("text/plain", t.id);
      });
      el.addEventListener("dragend", () => {
        dragId = "";
        el.removeAttribute("data-dragging");
        for (const c of body.querySelectorAll("[data-over]")) c.removeAttribute("data-over");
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

    const boardView = (d: TicketsData, foldable = false): HTMLElement => {
      const groups = byColumn(d);
      const root = h("div", { class: foldable ? "nc-board tk-cols" : "nc-board" });
      const last = [...groups.keys()].pop();
      for (const [col, list] of groups) {
        const id = `col:${col}`;
        const isOpen = !foldable || (folds[id] ?? col !== last);
        const toggle = (): void => {
          folds[id] = !isOpen;
          void saveFold(id, !isOpen);
          render();
        };
        const label = h("span", {}, col);
        const count = h("span", { class: "nc-board-n" }, String(list.length));
        const head = foldable ? h("button", { type: "button", class: "tk-col-head", title: isOpen ? S.collapseColumn(col) : S.expandColumn(col) }, label, count) : undefined;
        head?.addEventListener("click", toggle);
        let top: HTMLElement | undefined = head;
        if (head && isOpen && col === last && list.length) {
          const clear = btn("", { "data-variant": "quiet", "data-icon": "", "data-clear": col, title: S.clearColumn(col), "aria-label": S.clearColumn(col) }, () => clearColumnDialog(col, list, act, () => {
            if (data) removeLocal(data, list.map((t) => t.id));
            render();
            refresh();
          }));
          clear.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-trash"/></svg>';
          top = h("div", { class: "tk-col-top" }, head, clear);
        }
        const sec = h(
          "section",
          { class: foldable && !isOpen ? "nc-board-col tk-col-rail" : "nc-board-col", "data-col": col },
          top ?? h("h4", { class: "nc-label" }, label, count),
          ...(isOpen ? list.map((t) => card(t)) : []),
        );
        sec.addEventListener("dragover", (e) => {
          if (!dragId) return;
          e.preventDefault();
          sec.setAttribute("data-over", "");
        });
        sec.addEventListener("dragleave", () => sec.removeAttribute("data-over"));
        sec.addEventListener("drop", (e) => {
          e.preventDefault();
          sec.removeAttribute("data-over");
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
          const row = h("div", { class: "tk-prog", "data-ticket": t.id }, h("b", { class: "tk-mono" }, t.key), h("div", { class: "nc-tseg" }, ...d.statuses.map((c, j) => h("i", { title: c, ...(j <= i ? { "data-on": "" } : {}), ...(j === i ? { "data-cur": "" } : {}) }))), h("span", { class: "tk-faint" }, columnOf(t, d.statuses)));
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
      return h("div", { class: "nc-board-unl" }, fold("unlinked", S.unlinked(shown.length), folds, true, ...rows));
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
          d.ignored?.length ? h("span", { class: "tk-end" }, btn(S.ignored(d.ignored.length), { "data-variant": "quiet", "data-ignored": "" }, () => ignoredDialog(d.ignored, act, refresh))) : false,
        ),
      );
      const scroll = h("div", { class: "tk-scroll" });
      if (!d.tickets.length) scroll.append(h("div", { class: "tk-hint" }, h("b", {}, S.empty), h("span", { class: "tk-faint" }, S.emptyHint)));
      else {
        const l = layout();
        scroll.append(l === "board" || l === "columns" ? boardView(d, l === "columns") : l === "list" || l === "compact" ? rowView(d, l === "compact") : l === "progress" ? progressView(d) : lanesView(d));
      }
      body.append(scroll);
      const unl = unlinkedView(d);
      if (unl) body.append(unl);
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
      headerActions: () => [{ id: "tk-new", label: S.add, icon: "plus", run: () => addTicketDialog(act, refresh) }],
      menu(): MenuItem[] {
        const d = data;
        return [
          { id: "tk-add", label: S.add, run: () => addTicketDialog(act, refresh) },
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
