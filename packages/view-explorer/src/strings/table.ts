export const tableStrings = {
  filter: "Filter rows",
  summary: (shown: number, total: number, columns: number) => `${shown} / ${total} rows · ${columns} columns`,
  capped: (max: number, total: number) => `Showing the first ${max} of ${total} rows; filter and sort cover all rows.`,
  truncated: "The file is over 5 MB: only the first part is shown.",
  empty: "Nothing to show",
  types: { number: "number", date: "date", boolean: "bool", text: "text" },
};
