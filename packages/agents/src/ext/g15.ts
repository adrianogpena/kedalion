// g15: settings groups, topics, routes. The routes reach the live state only through `AgentsService` (filled by g16's start()).
// Spec: agents.md L183-212 (§ Settings keys), L213-225 (§ Refresh loop, topics and routes), L226-243 (§ Actions),
// L244-251 (§ Account admin and prefs), L252-264 (projects, search, skills routes), L286-292 (trace routes).
import type { AgentSessionView } from "../types";

/** What the routes need from the running module; g16 implements it in `start`. */
export interface AgentsService {
  sessions(): AgentSessionView[];
  /** Runs one action of agents.md § Actions by route name; returns the reply object. */
  action(name: string, input: unknown, signal: AbortSignal): Promise<unknown>;
  /** Stream routes (agents.search). */
  stream(name: string, input: unknown, signal: AbortSignal): AsyncIterable<unknown>;
}

export { agentsSettings, resolveThresholds, USAGE_DEFAULT_PAIRS, type UsageMeter } from "../routes/settings";
export { agentsTopics, AGENTS_TOPIC_NAMES } from "../routes/topics";
export { agentsRoutes, AGENTS_ACTIONS, AGENTS_STREAM_ROUTES } from "../routes/routes";
