import type { DashboardSource, PanelKind } from "../types";
import { dayKey, isKey } from "./dates";
import { AGENDA_FIELDS, CALENDAR_FIELDS, CLOCK_FIELDS, COUNTDOWNS_FIELDS, ICS_SOURCE_FIELDS, SPRINT_FIELDS } from "./fields";
import { loadIcs } from "./load";

const TEN_MIN = 10 * 60_000;
const CALENDAR_DAYS = 62;

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

const calendarIcs: DashboardSource<{ icsUrl: string; from: string; days: number }> = {
  id: "calendar-ics",
  fields: ICS_SOURCE_FIELDS,
  actions: {
    async events(payload, config, ctx) {
      const p = asObject(payload);
      const icsUrl = typeof p.icsUrl === "string" ? p.icsUrl : (config?.icsUrl ?? "");
      const from = typeof p.from === "string" ? p.from : undefined;
      const days = typeof p.days === "number" ? p.days : undefined;
      return { events: await loadIcs(ctx, icsUrl, from, days) };
    },
  },
};

const calendar: DashboardSource<{ icsUrl: string }, { events: unknown[]; from: string; days: number }> = {
  id: "calendar",
  fields: CALENDAR_FIELDS,
  ttl: TEN_MIN,
  async fetch(config, ctx) {
    const from = `${dayKey(new Date(ctx.now())).slice(0, 8)}01`;
    return { events: await loadIcs(ctx, config.icsUrl, from, CALENDAR_DAYS), from, days: CALENDAR_DAYS };
  },
};

const agenda: DashboardSource<{ icsUrl: string; days: number }, { events: unknown[]; from: string; days: number }> = {
  id: "agenda",
  fields: AGENDA_FIELDS,
  ttl: TEN_MIN,
  async fetch(config, ctx) {
    const from = dayKey(new Date(ctx.now()));
    return { events: await loadIcs(ctx, config.icsUrl, from, config.days), from, days: config.days };
  },
};

/** The countdowns `items` text with `date | label` appended (unchanged for an invalid date). */
export function appendCountdown(items: string, date: unknown, label: unknown): string {
  const d = typeof date === "string" ? date.trim() : "";
  if (!isKey(d)) return items;
  const text = typeof label === "string" ? label.replace(/[\r\n|]+/g, " ").trim() : "";
  const line = text ? `${d} | ${text}` : d;
  return items && !/\n$/.test(items) ? `${items}\n${line}` : `${items}${line}`;
}

const countdowns: DashboardSource<{ items: string }> = {
  id: "countdowns",
  fields: COUNTDOWNS_FIELDS,
  actions: {
    add(payload, config) {
      const p = asObject(payload);
      return { items: appendCountdown(typeof config?.items === "string" ? config.items : "", p.date, p.label) };
    },
  },
};

export const calendarSourceList = (): DashboardSource[] => [calendarIcs, calendar, agenda, countdowns];

export const calendarKindList = (): PanelKind[] => [
  { id: "clock", category: "calendar", size: { w: 6, h: 8, minW: 2, minH: 4 }, fields: CLOCK_FIELDS, pauseOffscreen: false },
  { id: "calendar", category: "calendar", size: { w: 6, h: 18, minW: 2, minH: 10 }, fields: CALENDAR_FIELDS, source: "calendar" },
  { id: "sprint", category: "calendar", size: { w: 8, h: 6, minW: 2, minH: 4 }, fields: SPRINT_FIELDS },
  { id: "countdowns", category: "calendar", size: { w: 4, h: 8, minW: 2, minH: 4 }, fields: COUNTDOWNS_FIELDS },
  { id: "agenda", category: "calendar", size: { w: 5, h: 12, minW: 2, minH: 5 }, fields: AGENDA_FIELDS, source: "agenda" },
  { id: "formatters", category: "misc", size: { w: 8, h: 16, minW: 2, minH: 8 }, fields: [] },
];
