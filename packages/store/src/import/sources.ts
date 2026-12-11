// Skeleton: the source list in run order (projects and connections fill the id map before their readers).
import { agentsBrowserSources } from "./agents-browser";
import { coreDataSources } from "./core-data";
import { dashboardImportSources } from "./dashboard";
import { settingsSources } from "./settings";
import type { ImportSource } from "./types";

export function importSources(): ImportSource[] {
  return [...coreDataSources(), ...settingsSources(), ...dashboardImportSources(), ...agentsBrowserSources()];
}
