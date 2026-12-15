import { subscribeSource } from "../../host/source";
import { dashboardOpsStrings as S } from "@kedalion/strings";
import type { PanelCtx, PanelHandle, PanelRenderer, SourceState } from "../../types";
import { button, clear, h, hint } from "../ops/dom";
import type { TicketArg, TicketsData } from "../tickets/model";

export interface TimesheetPanelData {
  state: "ok" | "indexing" | "down";
  noRoots: boolean;
  week: { days: string[] };
  rows: { ticket: string; cells: { day: string; hours: number; commits: number }[]; total: number; commits: number }[];
  dayTotals: number[];
  total: number;
}

/** Hours as `h:mm`; empty for 0. */
export function fmtH(hours: number): string {
  const m = Math.round(hours * 60);
  return m > 0 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}` : "";
}

export const NO_TICKET = "(no ticket)";

const localDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const timesheetRenderer: PanelRenderer = {
  kind: "timesheet",
  mount(body: HTMLElement, ctx: PanelCtx): PanelHandle {
    let data: TimesheetPanelData | undefined;

    const copy = (key: string) => {
      void (globalThis.navigator?.clipboard?.writeText(key) ?? Promise.resolve()).catch(() => {});
    };

    // The Tickets board: only its keys (and aliases) are links, and the side panel takes the board data.
    let board: TicketsData | undefined;
    let offBoard: (() => void) | undefined;
    const followBoard = () => {
      offBoard ??= subscribeSource("tickets", {}, (d) => {
        if (!d) return;
        board = d as TicketsData;
        render();
      });
    };
    const onBoard = (key: string) => board?.tickets.find((t) => t.key.toUpperCase() === key.toUpperCase() || t.aliases.some((a) => a.toUpperCase() === key.toUpperCase()));

    const commitChip = (n: number, title?: string): HTMLElement => {
      const el = h("span", { class: "nc-chip ops-commits", ...(title ? { title } : {}) });
      el.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-branch"/></svg>';
      el.append(String(n));
      return el;
    };

    const ticketCell = (key: string, commits: number, includeGit: boolean): HTMLElement => {
      const td = h("td", {});
      const ticket = key === NO_TICKET ? undefined : onBoard(key);
      if (!ticket) td.append(key);
      else {
        const open = () => ctx.openSide("ticket", { id: ticket.id, data: board! } satisfies TicketArg);
        td.append(button(key, { class: "ops-link", "data-act": "ts-open", "data-id": key, title: S.tsOpenTicket }, open));
      }
      if (includeGit && commits > 0) td.append(" ", commitChip(commits, S.tsCommits));
      td.addEventListener("contextmenu", (ev) => {
        if (key === NO_TICKET) return;
        ev.preventDefault();
        copy(key);
      });
      return td;
    };

    const render = () => {
      clear(body);
      if (!String(ctx.config.roots ?? "").trim() || data?.noRoots) {
        body.append(hint(S.tsConfigureTitle, S.tsConfigureHint, button(S.tsConfigure, { "data-act": "cfg", "data-variant": "primary" }, () => ctx.openConfig())));
        return;
      }
      if (!data) return;
      if (data.rows.some((r) => r.ticket !== NO_TICKET)) followBoard();
      if (data.state === "indexing" && !data.rows.length) {
        body.append(hint(S.tsIndexing, S.tsIndexingHint, h("span", { class: "nc-spin" })));
        return;
      }
      if (data.state === "down") body.append(h("p", { class: "nc-host-note", "data-tone": "warn" }, h("span", {}, S.tsDown)));
      const today = localDay(new Date());
      const includeGit = ctx.config.includeGit !== false;
      const days = data.week.days;
      const mark = (i: number): Record<string, string> => (days[i] === today ? { "data-today": "" } : {});

      const head = h("tr", {}, h("th", {}, S.tsTicket));
      days.forEach((_, i) => head.append(h("th", { class: "n", ...mark(i) }, S.tsDays[i] ?? "")));
      head.append(h("th", { class: "n" }, S.tsTotal));

      const tbody = h("tbody", {});
      for (const r of data.rows) {
        const tr = h("tr", { "data-ticket": r.ticket }, ticketCell(r.ticket, r.commits, includeGit));
        r.cells.forEach((c, i) => {
          const attrs: Record<string, string> = { class: "n", ...mark(i) };
          if (c.hours > 0) {
            attrs["data-h"] = "";
            attrs.style = `--h:${Math.min(1, c.hours / 8)}`;
          }
          const td = h("td", attrs, fmtH(c.hours));
          if (includeGit && c.commits > 0 && c.hours === 0) td.append(commitChip(c.commits));
          tr.append(td);
        });
        tr.append(h("td", { class: "n" }, h("b", {}, fmtH(r.total))));
        tbody.append(tr);
      }

      const foot = h("tr", {}, h("th", {}, S.tsDayTotal));
      data.dayTotals.forEach((t, i) => foot.append(h("th", { class: "n", ...mark(i) }, fmtH(t))));
      foot.append(h("th", { class: "n", "data-week-total": "" }, fmtH(data.total)));

      body.append(
        h("table", { class: "ops-table" }, h("thead", {}, head), tbody, h("tfoot", {}, foot)),
        h("div", { class: "ops-foot" }, S.tsFoot(days[0] ?? "", Number(ctx.config.idleMinutes ?? 15))),
      );
    };

    render();
    return {
      update(d: unknown, _state: SourceState | undefined) {
        data = d as TimesheetPanelData | undefined;
        render();
      },
      destroy() {
        offBoard?.();
        clear(body);
      },
    };
  },
};
