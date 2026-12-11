// g18: timesheet. Spec: dashboard.md L198-213; agents.md "Timesheet scanner". OLD: kedalion/packages/view-grid/src/panels/timesheet/{analysis,folders,git-email,server}.ts.
// Code goes in ../timesheet/. Tables `timesheet_slot` and `session` belong to agents and are only read.
import { notImplemented } from "../skeleton";
import type { DashboardSource, PanelKind } from "../types";

export type IndexerState = "ok" | "indexing" | "down";
/** P3 wires it to the agents indexer; "ok" until then. */
export function setIndexerState(_get: () => IndexerState): void {
  return notImplemented("g18");
}
/** `timesheet` and `git-email`. */
export function timesheetSources(): DashboardSource[] {
  return notImplemented("g18");
}
export function timesheetKinds(): PanelKind[] {
  return notImplemented("g18");
}
