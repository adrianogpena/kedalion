import { setting, settingsGroup } from "@kedalion/contract";
import { z } from "zod";

export const sqlSettings = settingsGroup("sql", {
  maxRows: setting(z.number().int().min(1).max(100_000), { label: "Maximum rows per run", default: 1000 }),
  confirmDestructive: setting(z.boolean(), { label: "Confirm destructive statements", default: true }),
});

/** Settings group `data` (keys `data.sql.*`); g15 and the UI groups add their keys inside `sql`. */
export const dataSettings = {
  data: settingsGroup("data", { sql: sqlSettings.prefault({}) }),
};
