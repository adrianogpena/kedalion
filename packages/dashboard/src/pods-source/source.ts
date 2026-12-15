import { notifyLines, baselineMode } from "@kedalion/collectors";
import { AppError } from "@kedalion/contract";
import {
  kubeLogs,
  kubePaths,
  kubeProxy,
  kubectl as realKubectl,
  kubectlJson as realKubectlJson,
  NAME_RE,
  parseTail,
  ProxyUnavailable,
  validateTarget,
  type KubectlOptions,
  type LogMessage,
  type PodLogTarget,
} from "@kedalion/kube";
import { sourceError, toolMissing } from "../ext/g3";
import { classifyKubeError } from "../pods/errors";
import { mapPods, parsePodClusters, podConfigMaps, podFields, readContexts } from "../pods/model";
import { parseMetrics, podOverview, sanitizePod } from "../pods/detail";
import { createPodWatch, type PodWatch } from "../pods/watch";
import type { Pod, PodCluster } from "../pods/types";
import type { DashboardSource, PanelKind, SourceCtx } from "../types";

export interface PodsConfig {
  clusters: string;
  refreshSec: number;
  showHealthy: boolean;
  notify: boolean;
}

export interface PodClusterState {
  context: string;
  namespace: string;
  error?: { class: string; message: string; login: boolean };
}

export interface PodsData {
  clusters: PodClusterState[];
  pods: Pod[];
}

export interface PodSourceDeps {
  proxy: Pick<typeof kubeProxy, "get" | "reset">;
  logs: { subscribe(target: PodLogTarget, tail: number, listener: (m: LogMessage) => void): () => void };
  kubectl: (args: readonly string[], opts?: KubectlOptions) => Promise<string>;
  kubectlJson: (args: readonly string[], opts?: KubectlOptions) => Promise<unknown>;
  watch?: PodWatch;
}

const TIMEOUT_MS = 30_000;
const LIST_TIMEOUT_MS = 10_000;
const INGRESS_CACHE_MS = 5 * 60_000;
const BACKOFF_CAP_MS = 15 * 60_000;

let sharedWatch: PodWatch | undefined;
const moduleWatch = (): PodWatch => (sharedWatch ??= createPodWatch());

interface ClusterResult {
  pods: Pod[];
  error?: PodClusterState["error"];
}

const idOf = (c: { context: string; namespace: string }) => `${c.context}/${c.namespace}`;

export function createPodSource(deps?: Partial<PodSourceDeps>): DashboardSource<PodsConfig, PodsData> {
  const proxy = deps?.proxy ?? kubeProxy;
  const logs = deps?.logs ?? kubeLogs;
  const kubectl = deps?.kubectl ?? realKubectl;
  const kubectlJson = deps?.kubectlJson ?? realKubectlJson;
  const watch = (): PodWatch => deps?.watch ?? moduleWatch();

  const ingressCache = new Map<string, { at: number; json: unknown }>();
  const results = new Map<string, ClusterResult>();
  const failures = new Map<string, { count: number; until: number }>();

  const resultKey = (c: PodCluster) => `${idOf(c)}\n${JSON.stringify(c.patterns)}`;

  /** A read through the proxy; the same read by kubectl when the proxy is unavailable. */
  async function read(
    c: { context: string; namespace?: string },
    path: () => string,
    args: readonly string[],
    ctx: Pick<SourceCtx, "signal">,
    timeout: number,
    raw = false,
  ): Promise<unknown> {
    try {
      return await proxy.get(c.context, path(), ctx.signal, timeout);
    } catch (err) {
      if (!(err instanceof ProxyUnavailable) || ctx.signal.aborted) throw err;
    }
    const opts = { context: c.context, namespace: c.namespace, signal: ctx.signal, timeout };
    if (raw) return JSON.parse(await kubectl(["get", "--raw", path()], { context: c.context, signal: ctx.signal, timeout }));
    return kubectlJson(args, opts);
  }

  async function ingresses(c: PodCluster, ctx: SourceCtx): Promise<unknown> {
    const key = idOf(c);
    const hit = ingressCache.get(key);
    if (hit && ctx.now() - hit.at < INGRESS_CACHE_MS) return hit.json;
    const json = await read(c, () => kubePaths.ingresses(c.namespace), ["get", "ingress"], ctx, LIST_TIMEOUT_MS);
    ingressCache.set(key, { at: ctx.now(), json });
    return json;
  }

  async function podList(c: PodCluster, ctx: SourceCtx): Promise<Pod[]> {
    const podsCall = read(c, () => kubePaths.pods(c.namespace), ["get", "pods"], ctx, LIST_TIMEOUT_MS);
    const [list, ing] = await Promise.all([podsCall, ingresses(c, ctx).catch(() => undefined)]);
    return mapPods(list, c, ing);
  }

  const messageOf = (err: unknown): string => {
    if (err instanceof AppError && err.code === "timeout") return "timed out";
    return String((err as Error)?.message ?? err);
  };

  async function fetchCluster(c: PodCluster, ctx: SourceCtx): Promise<ClusterResult> {
    let result: ClusterResult;
    const id = idOf(c);
    try {
      result = { pods: await podList(c, ctx) };
      failures.delete(id);
    } catch (err) {
      if (ctx.signal.aborted) throw err;
      if (err instanceof AppError && err.code === "kubectl_missing") throw toolMissing("kubectl");
      result = { pods: [], error: classifyKubeError(messageOf(err)) };
      const count = (failures.get(id)?.count ?? 0) + 1;
      failures.set(id, { count, until: 0 });
    }
    results.set(resultKey(c), result);
    return result;
  }

  function merge(clusters: readonly PodCluster[]): PodsData {
    const out: PodsData = { clusters: [], pods: [] };
    for (const c of clusters) {
      const r = results.get(resultKey(c));
      if (!r) continue;
      out.clusters.push({ context: c.context, namespace: c.namespace, ...(r.error ? { error: r.error } : {}) });
      out.pods.push(...r.pods);
    }
    return out;
  }

  function toast(c: PodCluster, r: ClusterResult, config: PodsConfig, ctx: SourceCtx) {
    if (r.error || config.notify === false || baselineMode() === "ask") return;
    const events = watch().update(c, r.pods);
    notifyLines((t) => ctx.notify(t), "Pods", events);
  }

  const intervalMs = (config: PodsConfig) => Math.max(5, config.refreshSec) * 1000;

  async function run(c: PodCluster, config: PodsConfig, ctx: SourceCtx, force: boolean): Promise<void> {
    const id = idOf(c);
    const f = failures.get(id);
    if (!force && f && ctx.now() < f.until && results.has(resultKey(c))) return;
    if (force) proxy.reset(c.context);
    const r = await fetchCluster(c, ctx);
    if (r.error) {
      const count = failures.get(id)?.count ?? 1;
      const base = intervalMs(config);
      const wait = Math.min(base * 2 ** count, Math.max(BACKOFF_CAP_MS, base));
      failures.set(id, { count, until: ctx.now() + wait });
    }
    toast(c, r, config, ctx);
  }

  /** `readOnly` lets another panel (Tickets) read a pod outside this panel's clusters, like the log stream does. */
  function pick(config: PodsConfig, payload: unknown, readOnly = false): { cluster: PodCluster; pod: string } {
    const p = (payload ?? {}) as { context?: unknown; namespace?: unknown; pod?: unknown };
    let cluster: PodCluster | undefined = parsePodClusters(config.clusters).find((c) => c.context === p.context && c.namespace === p.namespace);
    if (!cluster && readOnly) {
      const t = validateTarget({ context: p.context, namespace: p.namespace, pod: p.pod });
      if (t) cluster = { context: t.context, namespace: t.namespace, patterns: [] };
    }
    if (!cluster) throw sourceError("not-configured", "The cluster is not in the panel settings.");
    if (typeof p.pod !== "string" || !NAME_RE.test(p.pod)) throw sourceError("upstream", "Invalid pod name.");
    return { cluster, pod: p.pod };
  }

  const guard = async <T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (signal.aborted || !(err instanceof AppError)) throw err;
      if (err.code === "kubectl_missing") throw toolMissing("kubectl");
      if (err.code === "kubectl_failed") throw sourceError("upstream", "kubectl failed.", err.message);
      throw err;
    }
  };

  const tolerant = async <T>(p: Promise<T>, signal: AbortSignal): Promise<T | undefined> => {
    try {
      return await p;
    } catch (err) {
      if (signal.aborted) throw err;
      return undefined;
    }
  };

  const podJson = (c: PodCluster, pod: string, ctx: SourceCtx) => read(c, () => kubePaths.pod(c.namespace, pod), ["get", "pod", pod], ctx, TIMEOUT_MS);

  const contextsOf = async (ctx: SourceCtx) => readContexts(await kubectlJson(["config", "view"], { signal: ctx.signal, timeout: TIMEOUT_MS }));

  return {
    id: "pods",
    fields: podFields(),
    ttl: (config) => intervalMs(config),
    minIntervalMs: 5000,
    unchangedBackoff: true,
    notifies: true,
    async fetch(config, ctx) {
      const clusters = parsePodClusters(config.clusters);
      await Promise.all(
        clusters.map(async (c) => {
          await run(c, config, ctx, ctx.manual);
          ctx.partial(merge(clusters));
        }),
      );
      return merge(clusters);
    },
    streams: {
      async *logs(payload, _config, ctx) {
        const p = (payload ?? {}) as { context?: unknown; namespace?: unknown; pod?: unknown; tail?: unknown };
        const target = validateTarget({ context: p.context, namespace: p.namespace, pod: p.pod });
        if (!target) throw sourceError("upstream", "Invalid pod, context or namespace.");
        const tail = parseTail(p.tail);
        const queue: LogMessage[] = [];
        let wake: (() => void) | undefined;
        const signal = ctx.signal;
        const onAbort = () => wake?.();
        signal.addEventListener("abort", onAbort, { once: true });
        const leave = logs.subscribe(target, tail, (m) => {
          queue.push(m);
          wake?.();
        });
        try {
          for (;;) {
            while (queue.length > 0) {
              const m = queue.shift()!;
              yield m;
              if ("status" in m && m.status === "ended") return;
            }
            if (signal.aborted) return;
            await new Promise<void>((resolve) => {
              wake = resolve;
              if (queue.length > 0 || signal.aborted) resolve();
            });
            wake = undefined;
          }
        } finally {
          signal.removeEventListener("abort", onAbort);
          leave();
        }
      },
    },
    actions: {
      async cluster(payload, config, ctx) {
        const p = (payload ?? {}) as { context?: unknown; namespace?: unknown };
        const clusters = parsePodClusters(config.clusters);
        const c = clusters.find((x) => x.context === p.context && x.namespace === p.namespace);
        if (!c) throw sourceError("not-configured", "The cluster is not in the panel settings.");
        await run(c, config, ctx, true);
        return merge(clusters);
      },
      contexts: (_payload, _config, ctx) => guard(() => contextsOf(ctx), ctx.signal),
      async namespaces(payload, _config, ctx) {
        const context = (payload as { context?: unknown } | null)?.context;
        if (typeof context !== "string") throw sourceError("upstream", "Invalid context.");
        try {
          if (!(await contextsOf(ctx)).contexts.some((c) => c.name === context)) return [];
          const list = await read({ context }, kubePaths.namespaces, ["get", "namespaces"], ctx, TIMEOUT_MS);
          const items = (list as { items?: { metadata?: { name?: unknown } }[] } | null)?.items ?? [];
          return items.map((i) => i.metadata?.name).filter((n): n is string => typeof n === "string");
        } catch (err) {
          if (ctx.signal.aborted) throw err;
          return [];
        }
      },
      async detail(payload, config, ctx) {
        const { cluster, pod } = pick(config, payload, true);
        const metrics = tolerant(read(cluster, () => kubePaths.podMetrics(cluster.namespace, pod), [], ctx, TIMEOUT_MS, true), ctx.signal);
        const events = tolerant(
          read(cluster, () => kubePaths.podEvents(cluster.namespace, pod), ["get", "events", "--field-selector", `involvedObject.name=${pod},involvedObject.kind=Pod`], ctx, TIMEOUT_MS),
          ctx.signal,
        );
        const [json, metricsRaw, eventsRaw] = await guard(() => Promise.all([podJson(cluster, pod, ctx), metrics, events]), ctx.signal);
        const usage = parseMetrics(metricsRaw);
        return {
          pod: sanitizePod(json),
          ...(usage ? { usage } : {}),
          ...(eventsRaw ? { events: eventsRaw } : {}),
          overview: podOverview(json, metricsRaw, eventsRaw, ctx.now()),
        };
      },
      async restart(payload, config, ctx) {
        const { cluster, pod } = pick(config, payload);
        await guard(() => kubectl(["delete", "pod", pod], { context: cluster.context, namespace: cluster.namespace, signal: ctx.signal, timeout: TIMEOUT_MS }), ctx.signal);
        return { ok: true };
      },
      async describe(payload, config, ctx) {
        const { cluster, pod } = pick(config, payload, true);
        const opts = { context: cluster.context, namespace: cluster.namespace, signal: ctx.signal, timeout: TIMEOUT_MS };
        const [described, json, ing] = await guard(
          () =>
            Promise.all([
              kubectl(["describe", "pod", pod], opts),
              tolerant(podJson(cluster, pod, ctx), ctx.signal),
              tolerant(ingresses(cluster, ctx), ctx.signal),
            ]),
          ctx.signal,
        );
        const parts = [described];
        const maps = json ? podConfigMaps(json) : [];
        const labels = (json as { metadata?: { labels?: Record<string, string> } } | undefined)?.metadata?.labels ?? {};
        const urls = json && ing !== undefined ? mapPods({ items: [{ metadata: { name: pod, labels } }] }, { ...cluster, patterns: [pod.toLowerCase()] }, ing)[0]?.urls ?? [] : [];
        if (urls.length) parts.push(`\n===== Ingress =====\n${urls.join("\n")}\n`);
        const mapTexts = await Promise.all(
          maps.map((name) =>
            kubectl(["describe", "configmap", name], opts).then(
              (out) => `\n===== ConfigMap ${name} =====\n${out}`,
              () => `\n===== ConfigMap ${name} =====\n(unavailable)\n`,
            ),
          ),
        );
        parts.push(...mapTexts);
        return parts.join("\n");
      },
    },
  };
}

export function podKinds(): PanelKind[] {
  return [
    {
      id: "pods",
      category: "core",
      size: { w: 10, h: 12, minW: 2, minH: 5 },
      fields: podFields(),
      source: "pods",
    },
  ];
}
