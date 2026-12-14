export const sqliteStrings = {
  tables: "Tables",
  table: "table",
  view: "view",
  rows: (from: number, to: number, total: number) => `rows ${from}–${to} of ${total} · read-only`,
  previous: "Previous page",
  next: "Next page",
  noTables: "This database has no tables",
  noRows: "No rows",
};
