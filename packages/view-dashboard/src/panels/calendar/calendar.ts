import type { PanelConfig } from "@kedalion/contract/dashboard";
import { dashboardCalendarMiscStrings as S } from "@kedalion/strings";
import type { PanelHandle, PanelRenderer } from "../../types";
import { bool, num, str } from "../misc/cfg";
import { button, h, hint } from "../misc/dom";
import {
  addDays,
  addMonths,
  dayEvents,
  dayKey,
  daysBetween,
  eventsOf,
  inSprint,
  isoWeek,
  keyMs,
  monthMatrix,
  parseDated,
  splitWeeks,
  weekdayOf,
  sprintInfo,
  sprintName,
  sprintWorkingDays,
  weekRows,
  type DayEvent,
  type SprintInfo,
  type WeekStart,
} from "./dates";

type Layout = "month" | "twoWeeks" | "week";

const fmtDay = (key: string, opts: Intl.DateTimeFormatOptions): string => new Date(keyMs(key)).toLocaleDateString("en-GB", { ...opts, timeZone: "UTC" });
const short = (key: string): string => fmtDay(key, { day: "numeric", month: "short" });

const sprintCfg = (c: PanelConfig) => ({
  sprintStart: str(c, "sprintStart"),
  sprintLengthDays: num(c, "sprintLengthDays", 14),
  cutoffDays: num(c, "cutoffDays", 0),
});

/** Renders `fn` into `body` on every update; the shared shape of the simple panels. */
function simple(render: (cfg: PanelConfig, data: unknown) => Node, cfgOf: () => PanelConfig, body: HTMLElement): PanelHandle {
  let last: unknown;
  const draw = (): void => body.replaceChildren(render(cfgOf(), last));
  draw();
  return {
    update(data) {
      last = data;
      draw();
    },
    destroy: () => body.replaceChildren(),
  };
}

/* ---- calendar ---- */

export interface CalendarView {
  /** Months for `month`, 14-day steps for `twoWeeks`, weeks for `week`. */
  offset: number;
}

export function renderCalendar(cfg: PanelConfig, data: unknown, view: CalendarView, today: string, nav: { prev(): void; today(): void; next(): void; configure(): void }): HTMLElement {
  if (!str(cfg, "icsUrl").trim()) return hint(S.noCalendarUrl, "", button(S.configure, nav.configure, { primary: true }));
  const layout = (str(cfg, "layout", "month") as Layout) || "month";
  const weekStart: WeekStart = str(cfg, "weekStart", "mon") === "sun" ? "sun" : "mon";
  const showWeeks = bool(cfg, "showWeekNumbers");
  const { events, from, days } = eventsOf(data);
  const byDay = new Map<string, DayEvent[]>();
  const all = dayEvents(events);
  for (const e of all) (byDay.get(e.key) ?? byDay.set(e.key, []).get(e.key)!).push(e);
  const marked = new Map(parseDated(str(cfg, "markedDates")).map((m) => [m.date, m.label]));
  const sp = sprintInfo(sprintCfg(cfg), today);

  let rows: string[][];
  let title: string;
  let anchorMonth: string | undefined;
  if (layout === "month") {
    anchorMonth = addMonths(today, view.offset);
    rows = monthMatrix(anchorMonth, weekStart);
    title = fmtDay(anchorMonth, { month: "long", year: "numeric" });
  } else {
    const step = layout === "week" ? 7 : 14;
    rows = weekRows(addDays(today, view.offset * step), weekStart, layout === "week" ? 1 : 2);
    const first = rows[0]?.[0] ?? today;
    const last = rows[rows.length - 1]?.[6] ?? today;
    title = `${short(first)} – ${fmtDay(last, { day: "numeric", month: "short", year: "numeric" })}`;
  }

  const heads = (weekStart === "mon" ? S.weekdaysMon : S.weekdaysSun).map((x) => h("span", { class: "nc-cal-h", role: "columnheader" }, x));
  const grid = h("div", { class: "nc-cal nc-cq", role: "grid", "aria-label": S.calendarLabel, "data-wk": showWeeks });
  if (showWeeks) grid.append(h("span", { class: "nc-cal-h", role: "columnheader" }, S.weekNumberHead));
  grid.append(...heads);
  const loadedEnd = from ? addDays(from, Math.max(0, days - 1)) : "";
  let outside = false;
  for (const row of rows) {
    if (showWeeks) grid.append(h("span", { class: "nc-cal-h", role: "columnheader" }, String(isoWeek(row[0] ?? today))));
    for (const k of row) {
      const evs = (byDay.get(k) ?? []).slice(0, 2);
      const mk = marked.get(k);
      const isSprint = inSprint(sp, k);
      const isCut = sp?.cutoff === k;
      if (from && (k < from || k > loadedEnd)) outside = true;
      const label =
        fmtDay(k, { day: "numeric", month: "long" }) +
        (k === today ? `, ${S.todaySuffix}` : "") +
        (mk !== undefined ? `, ${S.markedPrefix}: ${mk}` : "") +
        (isSprint ? `, ${S.sprintWord}` : "") +
        (isCut ? `, ${S.cutoffWord}` : "");
      const cell = h("div", {
        class: "nc-cal-d",
        role: "gridcell",
        "aria-label": label,
        "data-other": anchorMonth !== undefined && k.slice(0, 7) !== anchorMonth.slice(0, 7),
        "aria-current": k === today ? "date" : null,
        "data-mark": mk !== undefined,
        "data-range": isSprint,
        "data-cutoff": isCut,
        "data-has": evs.length > 0 || mk !== undefined,
        "data-day": k,
      });
      cell.append(String(Number(k.slice(8))));
      for (const e of evs) cell.append(h("span", { class: "nc-cal-e" }, `${e.time ? `${e.time} ` : ""}${e.event.summary}`));
      if (mk !== undefined) cell.append(h("span", { class: "nc-cal-e", "data-tone": "warn" }, mk));
      grid.append(cell);
    }
  }

  const root = h("div", { class: "cm-cal" });
  root.append(
    h(
      "div",
      { class: "cm-toolbar" },
      h("b", {}, title),
      h(
        "span",
        { class: "cm-end" },
        button("‹", nav.prev, { title: S.previous }),
        button(S.today, nav.today),
        button("›", nav.next, { title: S.next }),
      ),
    ),
    h("div", { class: "cm-sec" }, grid, outside ? h("small", { class: "cm-faint" }, S.outsideRange) : null),
  );
  const upcoming = num(cfg, "upcoming", 5);
  if (upcoming > 0) {
    const up = all.filter((e) => e.key >= today).slice(0, upcoming);
    root.append(
      h(
        "div",
        { class: "cm-sec", "data-upcoming": "" },
        h("h4", {}, S.upcoming),
        ...(up.length
          ? up.map((e) =>
              h("div", { class: "cm-bar", "data-cols": "date" }, h("span", { class: "cm-muted" }, `${e.key.slice(5)} ${e.time}`.trim()), h("span", { class: "cm-trunc" }, e.event.summary)),
            )
          : [h("span", { class: "cm-faint" }, S.noUpcoming)]),
      ),
    );
  }
  return root;
}

const calendar: PanelRenderer = {
  kind: "calendar",
  mount(body, ctx) {
    const view: CalendarView = { offset: 0 };
    let last: unknown;
    const draw = (): void => {
      const nav = {
        prev: () => step(-1),
        next: () => step(1),
        today: () => {
          view.offset = 0;
          draw();
        },
        configure: () => ctx.openConfig(),
      };
      const step = (n: number): void => {
        view.offset += n;
        draw();
      };
      body.replaceChildren(renderCalendar(ctx.config, last, view, dayKey(new Date()), nav));
    };
    draw();
    return {
      update(data) {
        last = data;
        draw();
      },
      destroy: () => body.replaceChildren(),
    };
  },
};

/* ---- sprint ---- */

export function renderSprint(cfg: PanelConfig, today: string, configure: () => void): HTMLElement {
  if (!str(cfg, "sprintStart")) return hint(S.sprintHint, "", button(S.configure, configure, { primary: true }));
  const sp = sprintInfo(sprintCfg(cfg), today);
  if (!sp) return hint(S.sprintNotStarted);
  const name = sprintName(str(cfg, "namePattern", "Sprint {n}"), sp.number);
  const cutLabel = str(cfg, "cutoffLabel") || S.cutoffDefault;
  return sprintDays(sp, name, cutLabel, today, str(cfg, "layout", "row") === "weeks");
}

function sprintDays(sp: SprintInfo, name: string, cutLabel: string, today: string, weeks: boolean): HTMLElement {
  const days = sprintWorkingDays(sp);
  const rows = weeks ? splitWeeks(days) : [days];
  const columns = weeks ? 5 : Math.max(1, days.length);
  const root = h("div", { class: "cm-sprint" }, h("div", { class: "cm-sprint-head" }, h("b", {}, name), h("span", { class: "cm-faint" }, S.sprintLeft(sp.daysLeft))));
  for (const row of rows) {
    const list = h("ol", { class: "cm-sprint-days" });
    list.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
    for (const key of row) {
      const li = h("li", { class: "cm-sprint-day", "data-today": key === today, "data-past": key < today, "data-cutoff": sp.cutoff === key }, h("span", { class: "cm-sprint-wd" }, S.weekdaysSun[weekdayOf(key)] ?? ""), h("span", { class: "cm-sprint-num" }, String(Number(key.slice(8)))));
      if (sp.cutoff === key) li.setAttribute("title", cutLabel);
      if (weeks) li.style.gridColumn = String(weekdayOf(key));
      list.append(li);
    }
    root.append(list);
  }
  return root;
}

const sprint: PanelRenderer = {
  kind: "sprint",
  mount: (body, ctx) => simple(() => renderSprint(ctx.config, dayKey(new Date()), () => ctx.openConfig()), () => ctx.config, body),
};

/* ---- countdowns ---- */

export interface CountdownRow {
  date: string;
  label: string;
  days: number;
}

export function countdownRows(items: string, today: string, showPast: boolean): CountdownRow[] {
  return parseDated(items)
    .map((d) => ({ ...d, days: daysBetween(today, d.date) }))
    .filter((r) => showPast || r.days >= 0);
}

export const countdownText = (n: number): string => (n === 0 ? S.countdownToday : n === 1 ? S.countdownTomorrow : n < 0 ? S.countdownAgo(Math.abs(n)) : S.countdownDays(n));

export function renderCountdowns(cfg: PanelConfig, today: string): HTMLElement {
  const rows = countdownRows(str(cfg, "items"), today, bool(cfg, "showPast"));
  if (!rows.length) return hint(S.countdownsEmpty);
  if (str(cfg, "layout", "list") === "tiles") {
    return h(
      "div",
      { class: "cm-tilegrid" },
      ...rows.map((r) =>
        h("div", {}, h("b", { class: "cm-big" }, r.days < 0 ? `−${Math.abs(r.days)}` : String(r.days)), h("small", { class: "cm-faint" }, `${r.label ? `${r.label} · ` : ""}${r.date}`)),
      ),
    );
  }
  return h(
    "ul",
    { class: "cm-rows" },
    ...rows.map((r) =>
      h(
        "li",
        {},
        h(
          "div",
          { class: "cm-row" },
          h("div", { class: "cm-main" }, h("b", { class: "cm-trunc" }, r.label || r.date), h("small", { class: "cm-faint" }, r.date)),
          h("span", { class: r.days < 0 ? "cm-faint" : "" }, countdownText(r.days)),
        ),
      ),
    ),
  );
}

const countdowns: PanelRenderer = {
  kind: "countdowns",
  mount(body, ctx) {
    const date = h("input", { type: "date", class: "nc-input", "aria-label": S.countdownDate });
    const label = h("input", { type: "text", class: "nc-input", "aria-label": S.countdownLabel, placeholder: S.countdownLabel, maxlength: 60 });
    const list = h("div", {});
    const draw = (): void => list.replaceChildren(renderCountdowns(ctx.config, dayKey(new Date())));
    const add = async (): Promise<void> => {
      if (!date.value) return;
      const res = (await ctx.act("add", { date: date.value, label: label.value }, "countdowns")) as { items?: unknown };
      if (typeof res?.items === "string" && res.items !== str(ctx.config, "items")) await ctx.saveConfig({ items: res.items });
      date.value = "";
      label.value = "";
      form.style.display = "none";
      draw();
    };
    const form = h("div", { class: "cm-toolbar" }, date, label, button(S.countdownAdd, () => void add().catch(() => {}), { primary: true }));
    form.style.display = "none";
    body.replaceChildren(form, list);
    draw();
    return {
      update: draw,
      headerActions: () => [
        { id: "cd-new", label: S.countdownAdd, icon: "plus", run: () => {
            form.style.display = form.style.display === "none" ? "" : "none";
            if (form.style.display === "") date.focus();
          },
        },
      ],
      destroy: () => body.replaceChildren(),
    };
  },
};

/* ---- agenda ---- */

export function renderAgenda(cfg: PanelConfig, data: unknown, today: string, configure: () => void): HTMLElement {
  if (!str(cfg, "icsUrl").trim()) return hint(S.noCalendarUrl, "", button(S.configure, configure, { primary: true }));
  const days = num(cfg, "days", 7);
  const last = addDays(today, days - 1);
  const list = dayEvents(eventsOf(data).events).filter((e) => e.key >= today && e.key <= last);
  if (!list.length) return hint(S.noEvents(days));
  const compact = str(cfg, "layout", "list") === "compact";
  const showLoc = bool(cfg, "showLocation", true);
  const groups = new Map<string, DayEvent[]>();
  for (const e of list) (groups.get(e.key) ?? groups.set(e.key, []).get(e.key)!).push(e);
  const root = h("div", {});
  for (const [key, es] of groups) {
    if (!compact) root.append(h("div", { class: "cm-sec cm-dayhead" }, h("h4", {}, fmtDay(key, { weekday: "long", day: "numeric", month: "short" }))));
    root.append(
      h(
        "ul",
        { class: "cm-rows" },
        ...es.map((e) => {
          const loc = showLoc && e.event.location ? e.event.location : "";
          return h(
            "li",
            {},
            h(
              "div",
              { class: "cm-row" },
              h("span", { class: "cm-faint cm-num" }, `${compact ? `${key.slice(5)} ` : ""}${e.time || S.allDay}`),
              h("div", { class: "cm-main" }, h("b", { class: "cm-trunc" }, e.event.summary), loc && !compact ? h("small", { class: "cm-faint" }, loc) : null),
              loc && compact ? h("span", { class: "cm-end cm-faint" }, loc) : null,
            ),
          );
        }),
      ),
    );
  }
  return root;
}

const agenda: PanelRenderer = {
  kind: "agenda",
  mount: (body, ctx) => simple((cfg, data) => renderAgenda(cfg, data, dayKey(new Date()), () => ctx.openConfig()), () => ctx.config, body),
};

/* ---- clock ---- */

export interface ClockInfo {
  time: string;
  date: string;
  zone: string;
  invalid: boolean;
  parts: { h: number; m: number; s: number };
}

export function clockInfo(cfg: PanelConfig, now: Date): ClockInfo {
  let zone = str(cfg, "timeZone").trim();
  let invalid = false;
  if (zone) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone });
    } catch {
      invalid = true;
      zone = "";
    }
  }
  const tz = zone ? { timeZone: zone } : {};
  const time = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", ...(bool(cfg, "showSeconds", true) ? { second: "2-digit" } : {}), hour12: bool(cfg, "hour12"), ...tz });
  const date = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", ...tz });
  const p = new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23", ...tz }).formatToParts(now);
  const get = (t: string): number => Number(p.find((x) => x.type === t)?.value ?? 0);
  return { time, date, zone, invalid, parts: { h: get("hour") % 12, m: get("minute"), s: get("second") } };
}

function analog(cfg: PanelConfig, c: ClockInfo): string {
  const hand = (a: number, l: number, w: number): string => `<line x1="50" y1="50" x2="${(50 + l * Math.sin(a)).toFixed(2)}" y2="${(50 - l * Math.cos(a)).toFixed(2)}" stroke-width="${w}"/>`;
  const { h: hh, m, s } = c.parts;
  return `<svg viewBox="0 0 100 100" data-analog><circle class="f" cx="50" cy="50" r="46" stroke-width="2"/>${hand(((hh + m / 60) / 12) * 6.283, 24, 3)}${hand(((m + s / 60) / 60) * 6.283, 36, 2)}${bool(cfg, "showSeconds", true) ? hand((s / 60) * 6.283, 40, 1) : ""}</svg>`;
}

export function renderClock(cfg: PanelConfig, now: Date): HTMLElement {
  const c = clockInfo(cfg, now);
  const root = h("div", { class: "cm-clock" });
  if (str(cfg, "layout", "digital") === "analog") {
    const holder = h("div", {});
    holder.innerHTML = analog(cfg, c);
    root.append(holder.firstElementChild as Element);
  } else root.append(h("b", { "data-clock": "" }, c.time));
  if (bool(cfg, "showDate", true)) root.append(h("span", { class: "cm-muted" }, c.date));
  if (str(cfg, "layout", "digital") !== "analog" && c.zone) root.append(h("small", { class: "cm-faint" }, c.zone));
  if (c.invalid) root.append(h("small", { class: "cm-warn" }, str(cfg, "layout", "digital") === "analog" ? S.invalidZone : S.invalidZoneLocal));
  return root;
}

const clock: PanelRenderer = {
  kind: "clock",
  mount(body, ctx) {
    const draw = (): void => body.replaceChildren(renderClock(ctx.config, new Date()));
    draw();
    let timer: ReturnType<typeof setInterval> | undefined;
    let every = 0;
    const arm = (): void => {
      const ms = bool(ctx.config, "showSeconds", true) ? 1000 : 10_000;
      if (ms === every) return;
      if (timer !== undefined) clearInterval(timer);
      every = ms;
      timer = setInterval(draw, ms);
    };
    arm();
    return {
      update() {
        arm();
        draw();
      },
      destroy() {
        if (timer !== undefined) clearInterval(timer);
        body.replaceChildren();
      },
    };
  },
};

export const calendarPanels: PanelRenderer[] = [clock, calendar, sprint, countdowns, agenda];
