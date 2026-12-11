// g3: base. Spec: dashboard.md L15 (config cleaning), L47-48 (errors, readLimited), L55-80 (settings), L257 (columns), L261-269 (tables).
export { type SourceErrorCode, sourceError, toolMissing, dashboardInvalid, dashboardNotFound, dashboardFileError, sourceFetch, readLimited, codeForStatus, retryAfterMs } from "../base/errors";
export { cleanConfig, notifyField, ticketPatternField, validRegex, TICKET_PATTERN_DEFAULT } from "../base/config";
export { isHttpUrl, splitColumns, joinColumns, type ColumnsFormat } from "../base/columns";
export { dashboardMigrations } from "../base/migration";
export { dashboardSettings, readDashboardSettings, columnsSchema, DASHBOARD_SETTINGS_DEFAULTS } from "../base/settings";
