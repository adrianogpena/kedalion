import { send as httpSend } from "@kedalion/http";
import { mapLimit } from "@kedalion/collectors";
import { dashboardInvalid, isHttpUrl, notifyField, sourceError } from "../ext/g3";
import type { DashboardSource, PanelField, PanelKind } from "../types";
import { checkUrl, fetchJson, healthTone, lookup, metricOf, type HealthResult, type JsonMetricData, type SendFn } from "./health";
import { parseLinks } from "./lines";
import { systemStats, type SystemStats } from "./system";

export { healthTone };

const MAX_URLS = 20;

const lines = (key: string): PanelField => ({ key, type: "text", default: "", maxLength: 2000 });
const refreshMin: PanelField = { key: "refreshMin", type: "enum", default: 5, values: [1, 5, 15] };
const REQUEST_FIELDS: readonly PanelField[] = [
  { key: "environment", type: "string", default: "", maxLength: 200, options: "rest-environments" },
  { key: "headers", type: "text", default: "", maxLength: 2000 },
  { key: "insecure", type: "boolean", default: false },
];

const URL_HEALTH_FIELDS: readonly PanelField[] = [
  lines("urls"),
  { key: "layout", type: "enum", default: "list", values: ["list", "dots"] },
  { key: "timeoutMs", type: "number", default: 5000, min: 1000, max: 30000, integer: true },
  refreshMin,
  notifyField(true),
  ...REQUEST_FIELDS,
];

const JSON_METRIC_FIELDS: readonly PanelField[] = [
  { key: "url", type: "string", default: "", maxLength: 200 },
  { key: "path", type: "string", default: "", maxLength: 200 },
  { key: "label", type: "string", default: "", maxLength: 60 },
  { key: "unit", type: "string", default: "", maxLength: 20 },
  refreshMin,
  notifyField(false),
  ...REQUEST_FIELDS,
];

const SYSTEM_FIELDS: readonly PanelField[] = [
  { key: "layout", type: "enum", default: "tiles", values: ["tiles", "bars"] },
  { key: "show", type: "list", default: ["cpu", "memory", "disk", "uptime"], values: ["cpu", "memory", "disk", "uptime"] },
];

const LINKS_FIELDS: readonly PanelField[] = [lines("items"), { key: "layout", type: "enum", default: "list", values: ["list", "tiles"] }];
const NOTES_FIELDS: readonly PanelField[] = [{ key: "text", type: "text", default: "", maxLength: 4000 }];
const LOG_FIELDS: readonly PanelField[] = [{ key: "max", type: "enum", default: 20, values: [20, 50, 100, 200] }];

interface HealthConfig {
  urls: string;
  timeoutMs: number;
  refreshMin: number;
  environment: string;
  headers: string;
  insecure: boolean;
}
interface MetricConfig {
  url: string;
  path: string;
  label: string;
  unit: string;
  notify: boolean;
  refreshMin: number;
  environment: string;
  headers: string;
  insecure: boolean;
}

interface Seen {
  fails: number;
  state: "up" | "down";
}
const MAX_KEYS = 200;
/** Per source key and URL: consecutive failures and the state notified. */
const health = new Map<string, Map<string, Seen>>();

/** Forgets the failure counts (tests). */
export const resetHealthState = (): void => health.clear();

/** `up` or `down` per result: an entry that was `up` turns `down` at the second failure in a row; a first sighting records what it sees. */
function effectiveState(key: string, results: readonly HealthResult[]): Map<string, "up" | "down"> {
  const prev = health.get(key);
  const next = new Map<string, Seen>();
  const out = new Map<string, "up" | "down">();
  for (const r of results) {
    const before = prev?.get(r.url);
    let seen: Seen;
    if (r.ok) seen = { fails: 0, state: "up" };
    else {
      const fails = (before?.fails ?? 0) + 1;
      seen = { fails, state: !before || before.state === "down" || fails >= 2 ? "down" : "up" };
    }
    next.set(r.url, seen);
    out.set(r.url, seen.state);
  }
  health.delete(key);
  health.set(key, next);
  while (health.size > MAX_KEYS) health.delete(health.keys().next().value!);
  return out;
}

export function miscSources(deps: { send?: SendFn } = {}): DashboardSource[] {
  const send: SendFn = deps.send ?? httpSend;

  const urlHealth: DashboardSource<HealthConfig, HealthResult[]> = {
    id: "url-health",
    fields: URL_HEALTH_FIELDS,
    ttl: (c) => c.refreshMin * 60_000,
    usesEnvironment: true,
    notifies: true,
    async fetch(config, ctx) {
      const items = parseLinks(config.urls, MAX_URLS, true);
      const results = await mapLimit(items, MAX_URLS, (i) => checkUrl(send, ctx, config, i.label, i.url, config.timeoutMs));
      const state = effectiveState(ctx.key, results);
      ctx.changes(
        results.map((r) => ({ label: r.label, url: r.url, state: state.get(r.url) ?? "up" })),
        {
          key: (r) => r.url,
          sig: (r) => r.state,
          title: "URL health",
          line: (r) => `${r.label || r.url} ${r.state === "up" ? "recovered" : "is down"}`,
          url: (r) => (isHttpUrl(r.url) ? r.url : undefined),
          panel: "url-health",
        },
      );
      return results;
    },
  };

  const jsonMetric: DashboardSource<MetricConfig, JsonMetricData> = {
    id: "json-metric",
    fields: JSON_METRIC_FIELDS,
    ttl: (c) => c.refreshMin * 60_000,
    usesEnvironment: true,
    notifies: true,
    async fetch(config, ctx) {
      if (!config.url.trim()) throw sourceError("not-configured", "The API value is not set up.");
      if (!isHttpUrl(config.url) && !config.url.startsWith("{{")) throw dashboardInvalid("Only http(s) URLs are allowed");
      const data = metricOf(lookup(await fetchJson(send, ctx, config, config.url), config.path));
      if (config.notify === true) {
        const name = config.label || config.path || config.url;
        ctx.changes([data], {
          key: () => "value",
          sig: (d) => String(d.value ?? d.raw ?? ""),
          title: "Metric changed",
          line: (d) => `${name}: ${d.value ?? d.raw ?? "no value"}${config.unit ? ` ${config.unit}` : ""}`,
          panel: "json-metric",
        });
      }
      return data;
    },
  };

  const system: DashboardSource<unknown, SystemStats> = {
    id: "system",
    fields: SYSTEM_FIELDS,
    ttl: 10_000,
    minIntervalMs: 10_000,
    fetch: () => systemStats(),
  };

  const restEnvironments: DashboardSource = {
    id: "rest-environments",
    fields: [],
    actions: {
      "rest-environments": (_payload, _config, ctx) => {
        try {
          return (ctx.mctx.ctx.stores.data?.environments.list() ?? []).map((e) => ({ value: e.id, label: e.name }));
        } catch {
          return [];
        }
      },
    },
  };

  return [urlHealth, jsonMetric, system, restEnvironments];
}

export function miscKinds(): PanelKind[] {
  return [
    { id: "links", category: "misc", size: { w: 8, h: 10, minW: 2, minH: 4 }, fields: LINKS_FIELDS },
    { id: "notes", category: "misc", size: { w: 8, h: 12, minW: 2, minH: 4 }, fields: NOTES_FIELDS },
    { id: "url-health", category: "misc", size: { w: 8, h: 10, minW: 2, minH: 4 }, fields: URL_HEALTH_FIELDS, source: "url-health" },
    { id: "json-metric", category: "misc", size: { w: 6, h: 8, minW: 2, minH: 4 }, fields: JSON_METRIC_FIELDS, source: "json-metric" },
    { id: "system", category: "misc", size: { w: 10, h: 8, minW: 2, minH: 4 }, fields: SYSTEM_FIELDS, source: "system", allowMultiple: false },
    { id: "notification-log", category: "misc", size: { w: 10, h: 14, minW: 2, minH: 6 }, fields: LOG_FIELDS, allowMultiple: false },
  ];
}
