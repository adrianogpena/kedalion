/**
 * g9: Calendar/planning and Misc panels; side panel `toast`. Spec dashboard.md L231-249.
 * Mock: dashboard-panels.js:291-372, 450; dashboard.js:326-336; dashboard-data.js:52-65, 74-88, 309-329.
 */
import { calendarPanels } from "../panels/calendar/calendar";
import { basicPanels } from "../panels/misc/basic";
import { formatters } from "../panels/misc/formatters";
import { createLogPanel, toastSide } from "../panels/misc/log";
import { spellcheck } from "../panels/misc/spell";
import { registerPanel, registerSide } from "../registry";

/** Registers clock, calendar, sprint, countdowns, agenda, links, notes, url-health, json-metric, system, notification-log, formatters, spellcheck. */
export function registerCalendarMiscPanels(): () => void {
  const offs = [...calendarPanels, ...basicPanels, createLogPanel(), formatters, spellcheck].map((r) => registerPanel(r));
  offs.push(registerSide(toastSide));
  return () => {
    for (const off of offs) off();
  };
}
