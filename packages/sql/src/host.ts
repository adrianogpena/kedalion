import type { DataStore } from "@kedalion/contract/data-store";
import { late } from "@kedalion/core";
import type { SessionManager } from "./sessions";

/** The one session manager of the app (set by the sql module's `start`; tests set their own). */
export const sqlSessions = late<SessionManager>("sql sessions");

/** What the `data.sql.*` routes need from the app (set by the sql module's `start`; tests set their own). */
export interface SqlRouteDeps {
  store(): DataStore | undefined;
  /** `data.sql.maxRows`, read at the start of each run. */
  maxRows(): number;
  warn(message: string): void;
}
export const sqlRouteDeps = late<SqlRouteDeps>("sql routes");

let connectStringOf = (url: string): string => url;

/** `data` sets `parseOracleUrl(url).connectString` here (sql cannot import data). */
export function setConnectStringParser(fn: (url: string) => string): void {
  connectStringOf = fn;
}

export const connectStringFor = (url: string): string => connectStringOf(url);
