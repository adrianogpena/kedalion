// g16: calendar, planning, formatters. Spec: dashboard.md L231-237, L247. OLD: kedalion/packages/view-grid/src/panels/calendar/{ics,dates,server}.ts,
// panels/formatters/{json-tools,xml-tools}.ts. Code goes in ../calendar/ and ../formatters/.
import { notImplemented } from "../skeleton";
import type { DashboardSource, PanelKind } from "../types";

/** `calendar`, `agenda`, `calendar-ics`, `countdowns` (action `add` only). */
export function calendarSources(): DashboardSource[] {
  return notImplemented("g16");
}
/** Plus the kinds without a source: `sprint`, `clock`, `formatters`. */
export function calendarKinds(): PanelKind[] {
  return notImplemented("g16");
}
