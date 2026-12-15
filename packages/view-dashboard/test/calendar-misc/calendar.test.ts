import { describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { countdownRows, countdownText, renderAgenda, renderCalendar, renderClock, renderCountdowns, renderSprint } from "../../src/panels/calendar/calendar";
import { dayEvents, monthMatrix, sprintInfo } from "../../src/panels/calendar/dates";

useDom();

const nav = { prev() {}, today() {}, next() {}, configure() {} };
const events = [
  { summary: "Release freeze", start: "2026-12-11", end: "2026-12-12", allDay: true },
  { summary: "Demo", start: new Date(2026, 11, 14, 10, 0).toISOString(), end: new Date(2026, 11, 14, 11, 0).toISOString(), allDay: false, location: "Auditorium" },
  { summary: "Retro", start: new Date(2026, 11, 17, 14, 0).toISOString(), end: new Date(2026, 11, 17, 15, 0).toISOString(), allDay: false },
];
const data = { events, from: "2026-12-01", days: 62 };
const cfg = { icsUrl: "https://x.test/a.ics", layout: "month", weekStart: "mon", showWeekNumbers: false, upcoming: 5, markedDates: "2026-12-25 | Christmas", sprintStart: "2026-11-30", sprintLengthDays: 14, cutoffDays: 2 };

describe("calendar", () => {
  test("month grid has 42 days with events, today, mark and sprint range", () => {
    const el = renderCalendar(cfg, data, { offset: 0 }, "2026-12-10", nav);
    expect(el.querySelectorAll('[role="gridcell"]')).toHaveLength(42);
    const day = (k: string) => el.querySelector(`[data-day="${k}"]`) as HTMLElement;
    expect(day("2026-12-10").getAttribute("aria-current")).toBe("date");
    expect(day("2026-12-11").textContent).toContain("Release freeze");
    expect(day("2026-12-14").textContent).toContain("10:00 Demo");
    expect(day("2026-12-25").hasAttribute("data-mark")).toBe(true);
    expect(day("2026-12-25").textContent).toContain("Christmas");
    expect(day("2026-12-05").hasAttribute("data-range")).toBe(true);
    expect(day("2026-12-25").hasAttribute("data-range")).toBe(false);
    expect(day("2026-11-30").hasAttribute("data-other")).toBe(true);
    expect(el.querySelector("[data-upcoming]")?.textContent).toContain("Demo");
  });

  test("an empty address shows the hint", () => {
    expect(renderCalendar({ ...cfg, icsUrl: "" }, data, { offset: 0 }, "2026-12-10", nav).textContent).toContain("Add a calendar address");
  });

  test("the month matrix starts on the chosen weekday", () => {
    expect(monthMatrix("2026-12-10", "mon")[0]?.[0]).toBe("2026-11-30");
    expect(monthMatrix("2026-12-10", "sun")[0]?.[0]).toBe("2026-11-29");
  });

  test("all-day events cover their days, end exclusive", () => {
    const d = dayEvents([{ summary: "x", start: "2026-12-01", end: "2026-12-03", allDay: true }]);
    expect(d.map((e) => e.key)).toEqual(["2026-12-01", "2026-12-02"]);
  });

  test("agenda groups by day", () => {
    const el = renderAgenda({ icsUrl: "x", days: 7, layout: "list", showLocation: true }, data, "2026-12-10", () => {});
    expect(el.querySelectorAll(".cm-dayhead")).toHaveLength(2);
    expect(el.textContent).toContain("Auditorium");
  });
});

describe("sprint, countdowns, clock", () => {
  test("sprint days", () => {
    const el = renderSprint({ sprintStart: "2026-11-30", sprintLengthDays: 14, cutoffDays: 2, cutoffLabel: "Code freeze", namePattern: "Sprint {n}", layout: "row" }, "2026-12-10", () => {});
    expect(el.textContent).toContain("Sprint 1");
    expect(el.textContent).toContain("2 days left");
    expect(el.querySelectorAll(".cm-sprint-day").length).toBe(10);
    expect(el.querySelector('[data-cutoff]')?.getAttribute("title")).toBe("Code freeze");
    expect(sprintInfo({ sprintStart: "2026-11-30", sprintLengthDays: 14, cutoffDays: 2 }, "2026-12-10")?.cutoff).toBe("2026-12-10");
  });

  test("countdowns", () => {
    const rows = countdownRows("2026-12-25 | Christmas\n2026-12-01 | Budget", "2026-12-10", false);
    expect(rows.map((r) => [r.label, r.days])).toEqual([["Christmas", 15]]);
    expect(countdownRows("2026-12-01 | Budget", "2026-12-10", true)[0]?.days).toBe(-9);
    expect(countdownText(0)).toBe("today");
    expect(countdownText(1)).toBe("tomorrow");
    expect(countdownText(-3)).toBe("3 days ago");
    expect(renderCountdowns({ items: "", layout: "list" }, "2026-12-10").textContent).toContain("Add dates");
  });

  test("clock falls back to local time for an unknown zone", () => {
    const el = renderClock({ timeZone: "Nowhere/Land", showSeconds: true, showDate: true, layout: "digital" }, new Date(2026, 11, 10, 9, 5, 7));
    expect(el.querySelector("[data-clock]")?.textContent).toBe("09:05:07");
    expect(el.textContent).toContain("invalid zone");
  });
});
