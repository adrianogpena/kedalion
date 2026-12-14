import { setting, settingsGroup } from "@kedalion/contract";
import { z } from "zod";

const CASES = z.enum(["upper", "lower", "preserve"]);
const int = (min: number, max: number) => z.number().int().min(min).max(max);
const dateText = z.string().min(1).max(64);

const resultsSettings = settingsGroup("results", {
  nullText: setting(z.string().max(64), { label: "NULL text", default: "NULL" }),
  dateFormat: setting(dateText, { label: "Date format", default: "yyyy-MM-dd HH:mm:ss" }),
  hideMidnight: setting(z.boolean(), { label: "Hide midnight times", default: false }),
  timestampFormat: setting(dateText, { label: "Timestamp format", default: "yyyy-MM-dd HH:mm:ss.SSS" }),
  thousandsSeparator: setting(z.boolean(), { label: "Thousands separator", default: false }),
});

const formatSettings = settingsGroup("format", {
  keywordCase: setting(CASES, { label: "Keyword case", default: "upper" }),
  functionCase: setting(CASES, { label: "Function case", default: "lower" }),
  indent: setting(z.union([z.literal(2), z.literal(4), z.literal("tab")]), { label: "Indent", default: 2 }),
  columnsPerLine: setting(int(1, 50), { label: "Columns per line", default: 3 }),
  caseMaxWidth: setting(int(1, 500), { label: "CASE maximum width", default: 60 }),
  caseLayout: setting(z.enum(["auto", "always", "never"]), { label: "CASE layout", default: "auto" }),
  andOrPosition: setting(z.enum(["before", "after"]), { label: "AND/OR position", default: "before" }),
  newlineAfterSelect: setting(z.boolean(), { label: "Newline after SELECT", default: false }),
  singleColumnInline: setting(z.boolean(), { label: "Keep a single column inline", default: true }),
  conditionPerLine: setting(z.boolean(), { label: "One condition per line", default: false }),
  joinConditionOnNewLine: setting(z.boolean(), { label: "JOIN condition on a new line", default: false }),
  groupOrderListPerLine: setting(z.boolean(), { label: "GROUP BY and ORDER BY items on own lines", default: false }),
  fromTablesPerLine: setting(z.boolean(), { label: "FROM tables on own lines", default: true }),
  setItemsPerLine: setting(z.boolean(), { label: "SET items on own lines", default: true }),
  spaceAroundOperators: setting(z.boolean(), { label: "Spaces around operators", default: true }),
  subqueryNewlineAfterParen: setting(z.boolean(), { label: "Newline after a subquery parenthesis", default: true }),
  subqueryCloseParenOnOwnLine: setting(z.boolean(), { label: "Subquery closing parenthesis on own line", default: true }),
  blankLineBetweenStatements: setting(z.boolean(), { label: "Blank line between statements", default: true }),
});

export const sqlSettings = settingsGroup("sql", {
  maxRows: setting(int(1, 100_000), { label: "Maximum rows per run", default: 1000 }),
  copyFormat: setting(z.enum(["tsv", "csv", "markdown", "json", "insert"]), { label: "Copy format", default: "markdown" }),
  confirmDestructive: setting(z.boolean(), { label: "Confirm destructive statements", default: true }),
  queryTimeout: setting(int(0, 3600), { label: "Query timeout (seconds)", default: 0 }),
  results: resultsSettings.prefault({}),
  format: formatSettings.prefault({}),
});

/** Settings group `data` (keys `data.sql.*`); g15 and the UI groups add their keys inside `sql`. */
export const dataSettings = {
  data: settingsGroup("data", { sql: sqlSettings.prefault({}) }),
};
