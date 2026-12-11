// g19: module wiring (../module.ts, g19 only) and integration tests. Spec: dashboard.md L20, L83-85, L261-273, L280-290; lifecycle.md L28, L49, L111.
import { run } from "@kedalion/proc";
import type { DashboardSource, PanelKind, SourceAction } from "../types";
import { calendarKinds, calendarSources } from "./g16";
import { containerKinds, containerSources, podKinds, podSources } from "./g14";
import { dailyKinds, dailySources } from "./g17";
import { feedKinds, feedSources, miscKinds, miscSources } from "./g15";
import { assembleSources } from "./g5";
import { githubListKinds, githubListSources } from "./g6";
import { githubRepoKinds, githubRepoSources } from "./g7";
import { githubPrActions, githubTrackedKinds, githubTrackedSources } from "./g8";
import { jiraKinds, jiraSources } from "./g9";
import { ticketActions } from "./g12";
import { ticketKinds, ticketSources } from "./g11";
import { timesheetKinds, timesheetSources } from "./g18";

const withActions = (list: DashboardSource[], id: string, extra: Record<string, SourceAction>): DashboardSource[] =>
  list.map((s) => (s.id === id ? { ...s, actions: { ...s.actions, ...extra } } : s));

let sources: DashboardSource[] | undefined;
let kinds: PanelKind[] | undefined;

/** Every source, `pr`/`rc` merged into `github-prs` and the ticket actions into `tickets`. */
export function dashboardSources(): DashboardSource[] {
  if (sources) return sources;
  const github = withActions(githubListSources(), "github-prs", githubPrActions());
  const tickets = withActions(ticketSources(), "tickets", ticketActions());
  sources = assembleSources([
    github,
    githubRepoSources(),
    githubTrackedSources(),
    jiraSources(),
    tickets,
    podSources(),
    containerSources(),
    feedSources(),
    miscSources(),
    calendarSources(),
    dailySources(),
    timesheetSources(),
  ]);
  return sources;
}
/** Every kind of the catalog. */
export function dashboardKinds(): PanelKind[] {
  if (kinds) return kinds;
  kinds = [
    ...githubListKinds(),
    ...githubRepoKinds(),
    ...githubTrackedKinds(),
    ...jiraKinds(),
    ...ticketKinds(),
    ...podKinds(),
    ...containerKinds(),
    ...feedKinds(),
    ...miscKinds(),
    ...calendarKinds(),
    ...dailyKinds(),
    ...timesheetKinds(),
  ];
  return kinds;
}

/** Test seam: what the runtime uses for HTTP, processes and the clock. */
export interface DashboardDeps {
  fetch?: typeof fetch;
  run?: typeof run;
  now?: () => number;
}
let deps: DashboardDeps = {};
export function setDashboardDeps(next: DashboardDeps = {}): void {
  deps = next;
}
export const dashboardDeps = (): DashboardDeps => deps;

let environmentHandler: ((id: string) => Promise<void>) | undefined;
/** Set by the module at start, cleared at quit. */
export function bindEnvironmentChanged(handler: ((id: string) => Promise<void>) | undefined): void {
  environmentHandler = handler;
}

/** Hooks P3 calls: `environment.changed` published. */
export const dashboardHooks: { environmentChanged(id: string): Promise<void> } = {
  environmentChanged: (id) => environmentHandler?.(id) ?? Promise.resolve(),
};
