import { validContext, validNamespace } from "@kedalion/kube";
import { notifyField } from "../ext/g3";
import type { PanelField } from "../types";
import { podStatus, restartCount } from "./status";
import type { Pod, PodCluster, PodEntry, PodRow } from "./types";

export function podFields(): PanelField[] {
  return [
    { key: "clusters", type: "text", default: "", maxLength: 2000 },
    { key: "refreshSec", type: "number", default: 30, min: 5, max: 3600, integer: true },
    { key: "showHealthy", type: "boolean", default: true },
    notifyField(true, ["notifyHealth"]),
  ];
}

/** One line per entry: `<context> <namespace> <pattern>[,<pattern>…]`; the same (context, namespace) merges into one cluster, in first-seen order. */
export function parsePodClusters(text: string): PodCluster[] {
  const out: PodCluster[] = [];
  for (const line of (typeof text === "string" ? text : "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const [context, namespace, rest = ""] = trimmed.split(/\s+/, 3);
    if (!context || !namespace || !validContext(context) || !validNamespace(namespace)) continue;
    const patterns = rest.split(",").map((p) => p.trim().toLowerCase()).filter(Boolean);
    let cluster = out.find((c) => c.context === context && c.namespace === namespace);
    if (!cluster) {
      cluster = { context, namespace, patterns: [] };
      out.push(cluster);
    }
    for (const p of patterns) if (!cluster.patterns.includes(p)) cluster.patterns.push(p);
  }
  return out;
}

/** One entry per line and pattern (`<p1>,<p2>` splits), in text order. */
export function parseEntries(text: string): PodEntry[] {
  const out: PodEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const [context, namespace, rest = ""] = trimmed.split(/\s+/, 3);
    if (!context || !namespace || !validContext(context) || !validNamespace(namespace)) continue;
    for (const p of rest.split(",")) {
      const pod = p.trim().toLowerCase();
      if (pod) out.push({ context, namespace, pod });
    }
  }
  return out;
}

const isTracked = (name: string, patterns: readonly string[]): boolean => {
  const n = name.toLowerCase();
  return patterns.some((p) => p && n.includes(p.toLowerCase()));
};

const matchesEntry = (name: string, pod: string): boolean => !!pod && name.toLowerCase().includes(pod.toLowerCase());

/** Rows in entry order; a pod shows once, under the first entry that matches it. An entry without pods gets one empty row. */
export function podRows(entries: readonly PodEntry[], pods: readonly Pod[]): PodRow[] {
  const seen = new Set<string>();
  const rows: PodRow[] = [];
  for (const entry of entries) {
    let any = false;
    for (const pod of pods) {
      if (pod.context !== entry.context || pod.namespace !== entry.namespace || !matchesEntry(pod.name, entry.pod)) continue;
      any = true;
      const key = `${pod.context}/${pod.namespace}/${pod.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ entry, pod });
    }
    if (!any) rows.push({ entry, pod: undefined });
  }
  return rows;
}

interface IngressJson {
  spec?: {
    tls?: { hosts?: string[] }[];
    rules?: { host?: string; http?: { paths?: { path?: string; backend?: { service?: { name?: string }; serviceName?: string } }[] } }[];
  };
}

function ingressUrls(ingresses: unknown, labels: Record<string, string>, podName: string): string[] {
  const values = new Set(Object.values(labels));
  const urls = new Set<string>();
  for (const ing of (ingresses as { items?: IngressJson[] } | null | undefined)?.items ?? []) {
    const tlsHosts = new Set((ing.spec?.tls ?? []).flatMap((t) => t.hosts ?? []));
    for (const rule of ing.spec?.rules ?? []) {
      if (!rule.host) continue;
      for (const path of rule.http?.paths ?? []) {
        const service = path.backend?.service?.name ?? path.backend?.serviceName ?? "";
        if (!service || !(values.has(service) || podName.startsWith(`${service}-`))) continue;
        const p = path.path && path.path !== "/" ? path.path.replace(/\(.*$/, "") : "";
        urls.add(`${tlsHosts.has(rule.host) ? "https" : "http"}://${rule.host}${p}`);
      }
    }
  }
  return [...urls];
}

/** Pods of a `PodList` that match a pattern; `ingresses` is the raw ingress list or undefined. */
export function mapPods(list: unknown, cluster: PodCluster, ingresses?: unknown): Pod[] {
  const items: any[] = (list as { items?: any[] } | null)?.items ?? [];
  const pods: Pod[] = [];
  for (const p of items) {
    const name: string = p?.metadata?.name ?? "";
    if (!name || !isTracked(name, cluster.patterns)) continue;
    const statuses: any[] = p.status?.containerStatuses ?? [];
    const { text: status, tone } = podStatus(p);
    const readyCount = statuses.filter((c) => c.ready).length;
    const total = statuses.length || (p.spec?.containers?.length ?? 0);
    let lastRestartAt = "";
    let lastReason = "";
    for (const c of statuses) {
      const at: string = c.lastState?.terminated?.finishedAt ?? "";
      if (at > lastRestartAt) {
        lastRestartAt = at;
        lastReason = c.lastState?.terminated?.reason ?? "";
      }
    }
    const startedAt: string = p.status?.startTime ?? p.metadata?.creationTimestamp ?? "";
    const labels: Record<string, string> = p.metadata?.labels ?? {};
    const pod: Pod = {
      cluster: `${cluster.context}/${cluster.namespace}`,
      context: cluster.context,
      namespace: cluster.namespace,
      name,
      status,
      tone,
      healthy: status === "Running" && statuses.length > 0 && readyCount === statuses.length,
      ready: `${readyCount}/${total}`,
      restarts: restartCount(p),
      images: ((p.spec?.containers ?? []) as { image?: string }[]).map((c) => c.image ?? "").filter(Boolean),
      labels,
      urls: ingresses ? ingressUrls(ingresses, labels, name) : [],
    };
    if (lastRestartAt) pod.lastRestartAt = lastRestartAt;
    if (lastReason) pod.lastReason = lastReason;
    if (startedAt) pod.startedAt = startedAt;
    pods.push(pod);
  }
  return pods;
}

/** `readContexts` of the parsed `kubectl config view -o json`. */
export function readContexts(json: unknown): { contexts: { name: string; namespace?: string }[]; current?: string } {
  const cfg = (json && typeof json === "object" ? json : {}) as { contexts?: { name?: unknown; context?: { namespace?: unknown } }[]; "current-context"?: unknown };
  const contexts = (Array.isArray(cfg.contexts) ? cfg.contexts : []).flatMap((c) =>
    typeof c?.name === "string" ? [{ name: c.name, ...(typeof c.context?.namespace === "string" && c.context.namespace ? { namespace: c.context.namespace } : {}) }] : [],
  );
  const current = cfg["current-context"];
  return { contexts, ...(typeof current === "string" && current ? { current } : {}) };
}

/** Names of the ConfigMaps a pod mounts or references (volumes, env, envFrom). */
export function podConfigMaps(json: unknown): string[] {
  const spec = (json as { spec?: Record<string, any> } | null)?.spec ?? {};
  const names = new Set<string>();
  for (const v of spec.volumes ?? []) {
    if (v.configMap?.name) names.add(v.configMap.name);
    for (const s of v.projected?.sources ?? []) if (s.configMap?.name) names.add(s.configMap.name);
  }
  for (const c of [...(spec.containers ?? []), ...(spec.initContainers ?? [])]) {
    for (const e of c.envFrom ?? []) if (e.configMapRef?.name) names.add(e.configMapRef.name);
    for (const e of c.env ?? []) if (e.valueFrom?.configMapKeyRef?.name) names.add(e.valueFrom.configMapKeyRef.name);
  }
  return [...names].filter((n) => /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(n) || /^[a-z0-9][-a-z0-9.]*[a-z0-9]$/.test(n));
}
