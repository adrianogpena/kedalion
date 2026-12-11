// g18: timesheet. Spec: dashboard.md L198-213; agents.md "Timesheet scanner". OLD: kedalion/packages/view-grid/src/panels/timesheet/{analysis,folders,git-email,server}.ts.
// Code is in ../timesheet/. Tables `timesheet_slot` and `session` belong to agents and are only read.
export { setIndexerState, timesheetSources, timesheetKinds, computeTimesheet, timesheetFields, type IndexerState, type TimesheetConfig, type TimesheetData } from "../timesheet/source";
