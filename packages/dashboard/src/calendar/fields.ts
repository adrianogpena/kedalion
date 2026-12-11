import type { PanelField } from "../types";

const icsUrl: PanelField = { key: "icsUrl", type: "string", default: "", maxLength: 2000, format: "http-url" };

const sprintFields: readonly PanelField[] = [
  { key: "sprintStart", type: "date", default: "" },
  { key: "sprintLengthDays", type: "number", default: 14, min: 1, max: 60, integer: true },
  { key: "cutoffDays", type: "number", default: 0, min: 0, max: 60, integer: true },
  { key: "cutoffLabel", type: "string", default: "", maxLength: 30 },
];

export const CALENDAR_FIELDS: readonly PanelField[] = [
  { key: "layout", type: "enum", default: "month", values: ["month", "twoWeeks", "week"] },
  { key: "weekStart", type: "enum", default: "mon", values: ["mon", "sun"] },
  { key: "showWeekNumbers", type: "boolean", default: false },
  icsUrl,
  { key: "upcoming", type: "number", default: 5, min: 0, max: 20, integer: true },
  ...sprintFields,
  { key: "markedDates", type: "text", default: "" },
];

export const SPRINT_FIELDS: readonly PanelField[] = [
  ...sprintFields,
  { key: "namePattern", type: "string", default: "Sprint {n}", maxLength: 60 },
  { key: "layout", type: "enum", default: "row", values: ["row", "weeks"] },
];

export const COUNTDOWNS_FIELDS: readonly PanelField[] = [
  { key: "items", type: "text", default: "" },
  { key: "showPast", type: "boolean", default: false },
  { key: "layout", type: "enum", default: "list", values: ["list", "tiles"] },
];

export const AGENDA_FIELDS: readonly PanelField[] = [
  icsUrl,
  { key: "days", type: "number", default: 7, min: 1, max: 30, integer: true },
  { key: "showLocation", type: "boolean", default: true },
  { key: "layout", type: "enum", default: "list", values: ["list", "compact"] },
];

export const CLOCK_FIELDS: readonly PanelField[] = [
  { key: "timeZone", type: "string", default: "", maxLength: 64 },
  { key: "hour12", type: "boolean", default: false },
  { key: "showSeconds", type: "boolean", default: true },
  { key: "showDate", type: "boolean", default: true },
  { key: "layout", type: "enum", default: "digital", values: ["digital", "analog"] },
];

/** What the shared `calendar-ics` source takes: the URL and the window (`from` empty means today). */
export const ICS_SOURCE_FIELDS: readonly PanelField[] = [
  icsUrl,
  { key: "from", type: "date", default: "" },
  { key: "days", type: "number", default: 30, min: 1, max: 62, integer: true },
];
