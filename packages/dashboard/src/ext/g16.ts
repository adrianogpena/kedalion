// g16: calendar, planning, formatters. Spec: dashboard.md L231-237, L247. Code is in ../calendar/ and ../formatters/.
import { calendarKindList, calendarSourceList } from "../calendar/sources";
import type { DashboardSource, PanelKind } from "../types";

export { loadIcs, clearIcsCache } from "../calendar/load";
export { appendCountdown } from "../calendar/sources";
export { expandIcs, eventDays, type IcsEvent } from "../calendar/ics";
export {
  addDays,
  addMonths,
  countdownDays,
  dayKey,
  daysBetween,
  inSprint,
  isKey,
  isoWeek,
  markedDates,
  monthMatrix,
  parseDated,
  sprintInfo,
  sprintName,
  sprintWorkingDays,
  splitWeeks,
  weekRows,
  weekStartOf,
  weekdayOf,
  type DatedLabel,
  type SprintConfig,
  type SprintInfo,
  type WeekStart,
} from "../calendar/dates";
export { format as formatJson, minify as minifyJson, validate as validateJson, sortKeys as sortJsonKeys, lineCol, type JsonFailure } from "../formatters/json-tools";
export { formatXml, minifyXml, validateXml } from "../formatters/xml-tools";

/** `calendar`, `agenda`, `calendar-ics`, `countdowns` (action `add` only). */
export function calendarSources(): DashboardSource[] {
  return calendarSourceList();
}
/** Plus the kinds without a source: `sprint`, `clock`, `formatters`. */
export function calendarKinds(): PanelKind[] {
  return calendarKindList();
}
