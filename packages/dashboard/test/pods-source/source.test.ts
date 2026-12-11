import { describe, expect, test } from "bun:test";
import { AppError } from "@kedalion/contract";
import { ProxyHttpError, ProxyUnavailable, type LogMessage } from "@kedalion/kube";
import { createPodSource, podKinds, podSources, type PodSourceDeps } from "../../src/ext/g14";
import { createPodWatch } from "../../src/ext/g13";
import { createTestSourceCtx, type TestSourceCtx } from "../../src/testing";

const pod = (name: string, over: Record<string, unknown> = {}) => ({
  metadata: { name },
  spec: { containers: [{ image: "img" }] },
  status: { phase: "Running", containerStatuses: [{ ready: true, restartCount: 0, state: { running: {} } }], ...over },
});

const config = (clusters: string, over = {}) => ({ clusters, refreshSec: 30, showHealthy: true, notify: true, ...over });

interface Fakes {
  deps: PodSourceDeps;
  proxyCalls: string[];
  resets: string[];
  jsonCalls: string[][];
  kubectlCalls: string[][];
}

function fakes(handler: (context: string, path: string) => unknown, o: { kubectl?: (args: readonly string[]) => string; logs?: PodSourceDeps["logs"] } = {}): Fakes {
  const f: Fakes = {
    proxyCalls: [],
    resets: [],
    jsonCalls: [],
    kubectlCalls: [],
    deps: undefined as never,
  };
  f.deps = {
    proxy: {
      get: async (context, path) => {
        f.proxyCalls.push(`${context} ${path}`);
        return handler(context, path);
      },
      reset: (context) => void f.resets.push(context),
    },
    logs: o.logs ?? { subscribe: () => () => {} },
    kubectl: async (args) => {
      f.kubectlCalls.push([...args]);
      return o.kubectl ? o.kubectl(args) : "";
    },
    kubectlJson: async (args) => {
      f.jsonCalls.push([...args]);
      return { items: [pod("api-1")] };
    },
    watch: createPodWatch(),
  };
  return f;
}

const listFor = (path: string, pods: unknown[]) => (path.endsWith("/pods") ? { items: pods } : { items: [] });

describe("pods source", () => {
  test("kind and source shape", () => {
    const [s] = podSources();
    expect(s?.id).toBe("pods");
    expect(s?.minIntervalMs).toBe(5000);
    expect(s?.unchangedBackoff).toBe(true);
    expect(s?.notifies).toBe(true);
    expect(typeof s?.ttl === "function" ? s.ttl({ refreshSec: 30 }, undefined) : 0).toBe(30000);
    expect(podKinds()[0]).toMatchObject({ id: "pods", size: { w: 10, h: 12, minW: 2, minH: 5 }, source: "pods" });
  });

  test("proxy read, one fetch per distinct cluster", async () => {
    const f = fakes((_c, path) => listFor(path, [pod("api-1"), pod("web-1")]));
    const src = createPodSource(f.deps);
    const ctx = createTestSourceCtx();
    const data = await src.fetch!(config("dev apps api\ndev apps web"), ctx);
    expect(data.clusters).toEqual([{ context: "dev", namespace: "apps" }]);
    expect(data.pods.map((p) => p.name)).toEqual(["api-1", "web-1"]);
    expect(f.proxyCalls.filter((c) => c.endsWith("/pods"))).toHaveLength(1);
    expect(f.jsonCalls).toHaveLength(0);
  });

  test("falls back to kubectl when the proxy is unavailable", async () => {
    const f = fakes(() => {
      throw new ProxyUnavailable("down");
    });
    const src = createPodSource(f.deps);
    const data = await src.fetch!(config("dev apps api"), createTestSourceCtx());
    expect(data.pods.map((p) => p.name)).toEqual(["api-1"]);
    expect(f.jsonCalls[0]).toEqual(["get", "pods"]);
  });

  test("an API error is the cluster's error, no fallback; a dead cluster does not block the others", async () => {
    const f = fakes((context, path) => {
      if (context === "dead") throw new ProxyHttpError(403, "Error from server (Forbidden): pods is forbidden");
      return listFor(path, [pod("api-1")]);
    });
    const src = createPodSource(f.deps);
    const data = await src.fetch!(config("dead apps api\nok apps api"), createTestSourceCtx());
    expect(data.clusters[0]).toMatchObject({ context: "dead", error: { class: "forbidden", login: false } });
    expect(data.clusters[1]).toEqual({ context: "ok", namespace: "apps" });
    expect(data.pods).toHaveLength(1);
    expect(f.jsonCalls).toHaveLength(0);
  });

  test("partial after each cluster", async () => {
    const f = fakes((_c, path) => listFor(path, [pod("api-1")]));
    const src = createPodSource(f.deps);
    const ctx = createTestSourceCtx();
    await src.fetch!(config("a apps api\nb apps api"), ctx);
    expect(ctx.partials).toHaveLength(2);
    expect((ctx.partials[1] as { clusters: unknown[] }).clusters).toHaveLength(2);
  });

  test("kubectl missing is the tool-missing error", async () => {
    const f = fakes(() => {
      throw new ProxyUnavailable("down");
    });
    f.deps.kubectlJson = async () => {
      throw new AppError("internal", "kubectl_missing", "kubectl is not installed or not on PATH.");
    };
    const src = createPodSource(f.deps);
    await expect(src.fetch!(config("dev apps api"), createTestSourceCtx())).rejects.toMatchObject({ code: "source-tool-missing" });
  });

  test("a failing cluster is skipped until its wait ends; a manual refresh resets it and the proxy", async () => {
    let now = 1_000_000;
    let fail = true;
    const f = fakes((_c, path) => {
      if (fail) throw new ProxyHttpError(500, "Error from server (InternalError): boom");
      return listFor(path, [pod("api-1")]);
    });
    const src = createPodSource(f.deps);
    const ctx = createTestSourceCtx({ now: () => now });
    const cfg = config("dev apps api");
    let data = await src.fetch!(cfg, ctx);
    expect(data.clusters[0]?.error).toBeDefined();
    const calls = f.proxyCalls.length;
    now += 10_000;
    data = await src.fetch!(cfg, ctx);
    expect(f.proxyCalls.length).toBe(calls);
    expect(data.clusters[0]?.error).toBeDefined();
    now += 20 * 60_000;
    fail = false;
    data = await src.fetch!(cfg, ctx);
    expect(f.proxyCalls.length).toBeGreaterThan(calls);
    expect(data.clusters[0]?.error).toBeUndefined();

    fail = true;
    now += 60_000;
    await src.fetch!(cfg, ctx);
    fail = false;
    const before = f.proxyCalls.length;
    const manual: TestSourceCtx = { ...ctx, manual: true };
    data = await src.fetch!(cfg, manual);
    expect(f.proxyCalls.length).toBeGreaterThan(before);
    expect(f.resets).toEqual(["dev"]);
    expect(data.clusters[0]?.error).toBeUndefined();
  });

  test("the toast: first poll silent, then Killed for a deleted pod; none when notify is off", async () => {
    let pods = [pod("api-1"), pod("api-2")];
    const f = fakes((_c, path) => listFor(path, pods));
    const src = createPodSource(f.deps);
    const ctx = createTestSourceCtx();
    await src.fetch!(config("dev apps api"), ctx);
    expect(ctx.toasts).toEqual([]);
    pods = [pod("api-1")];
    await src.fetch!(config("dev apps api"), ctx);
    expect(ctx.toasts).toHaveLength(1);
    expect(ctx.toasts[0]).toMatchObject({ title: "Pods - Killed" });
    expect(ctx.toasts[0]?.body).toContain("dev/apps/api-2 (Deleted)");

    const off = fakes((_c, path) => listFor(path, pods));
    const src2 = createPodSource(off.deps);
    const ctx2 = createTestSourceCtx();
    pods = [pod("api-1"), pod("api-2")];
    await src2.fetch!(config("dev apps api", { notify: false }), ctx2);
    pods = [pod("api-1")];
    await src2.fetch!(config("dev apps api", { notify: false }), ctx2);
    expect(ctx2.toasts).toEqual([]);
  });

  test("no toast from a cluster with an error", async () => {
    let fail = false;
    const f = fakes((_c, path) => {
      if (fail) throw new ProxyHttpError(500, "Error from server (InternalError): x");
      return listFor(path, [pod("api-1")]);
    });
    const src = createPodSource(f.deps);
    const ctx = createTestSourceCtx();
    await src.fetch!(config("dev apps api"), ctx);
    fail = true;
    await src.fetch!(config("dev apps api"), { ...ctx, manual: true });
    expect(ctx.toasts).toEqual([]);
  });

  test("actions refuse a cluster that is not in the config and a bad pod name", async () => {
    const src = createPodSource(fakes(() => ({})).deps);
    const ctx = createTestSourceCtx();
    const cfg = config("dev apps api");
    await expect(src.actions!.detail!({ context: "x", namespace: "apps", pod: "api-1" }, cfg, ctx)).rejects.toMatchObject({ message: "The cluster is not in the panel settings." });
    await expect(src.actions!.detail!({ context: "dev", namespace: "apps", pod: "Bad Name" }, cfg, ctx)).rejects.toMatchObject({ message: "Invalid pod name." });
  });

  test("restart refused by the confirm runs nothing", async () => {
    const f = fakes(() => ({}));
    const src = createPodSource(f.deps);
    const ctx = createTestSourceCtx();
    const asked: { message: string; danger?: boolean }[] = [];
    (ctx.mctx as { confirm: unknown }).confirm = {
      ask: async (q: { message: string; danger?: boolean }) => {
        asked.push(q);
        return { ok: false };
      },
    };
    const r = await src.actions!.restart!({ context: "dev", namespace: "apps", pod: "api-1" }, config("dev apps api"), ctx);
    expect(r).toEqual({ ok: false });
    expect(asked[0]?.message).toBe("Delete pod api-1 in dev/apps? Its controller creates a new one; a pod without a controller is gone.");
    expect(asked[0]?.danger).toBe(true);
    expect(f.kubectlCalls).toEqual([]);
  });

  test("restart confirmed deletes the pod", async () => {
    const f = fakes(() => ({}));
    const src = createPodSource(f.deps);
    const ctx = createTestSourceCtx();
    (ctx.mctx as { confirm: unknown }).confirm = { ask: async () => ({ ok: true }) };
    const r = await src.actions!.restart!({ context: "dev", namespace: "apps", pod: "api-1" }, config("dev apps api"), ctx);
    expect(r).toEqual({ ok: true });
    expect(f.kubectlCalls).toEqual([["delete", "pod", "api-1"]]);
  });

  test("kubectl failure carries stderr as detail", async () => {
    const f = fakes(() => ({}));
    f.deps.kubectl = async () => {
      throw new AppError("internal", "kubectl_failed", "denied");
    };
    const src = createPodSource(f.deps);
    const ctx = createTestSourceCtx();
    (ctx.mctx as { confirm: unknown }).confirm = { ask: async () => ({ ok: true }) };
    await expect(src.actions!.restart!({ context: "dev", namespace: "apps", pod: "api-1" }, config("dev apps api"), ctx)).rejects.toMatchObject({ message: "kubectl failed.", detail: "denied" });
  });

  test("contexts and namespaces", async () => {
    const f = fakes((_c, path) => (path === "/api/v1/namespaces" ? { items: [{ metadata: { name: "apps" } }, { metadata: { name: "kube-system" } }] } : {}));
    f.deps.kubectlJson = async () => ({ contexts: [{ name: "dev", context: { namespace: "apps" } }], "current-context": "dev" });
    const src = createPodSource(f.deps);
    const ctx = createTestSourceCtx();
    expect(await src.actions!.contexts!(null, config(""), ctx)).toEqual({ contexts: [{ name: "dev", namespace: "apps" }], current: "dev" });
    expect(await src.actions!.namespaces!({ context: "dev" }, config(""), ctx)).toEqual(["apps", "kube-system"]);
    expect(await src.actions!.namespaces!({ context: "other" }, config(""), ctx)).toEqual([]);
  });

  test("describe adds the ConfigMaps and marks a failing one unavailable", async () => {
    const f = fakes(
      (_c, path) => {
        if (path.endsWith("/pods/api-1")) return { metadata: { labels: {} }, spec: { volumes: [{ configMap: { name: "cfg-a" } }, { configMap: { name: "cfg-b" } }] } };
        return { items: [] };
      },
      {
        kubectl: (args) => {
          if (args[1] === "configmap" && args[2] === "cfg-b") throw new AppError("internal", "kubectl_failed", "nope");
          return `described ${args.slice(1).join(" ")}`;
        },
      },
    );
    const src = createPodSource(f.deps);
    const text = (await src.actions!.describe!({ context: "dev", namespace: "apps", pod: "api-1" }, config("dev apps api"), createTestSourceCtx())) as string;
    expect(text).toContain("described pod api-1");
    expect(text).toContain("===== ConfigMap cfg-a =====\ndescribed configmap cfg-a");
    expect(text).toContain("===== ConfigMap cfg-b =====\n(unavailable)");
  });

  test("log stream ends on ended and leaves", async () => {
    let left = 0;
    const logs: PodSourceDeps["logs"] = {
      subscribe: (_t, tail, l) => {
        expect(tail).toBe(500);
        queueMicrotask(() => {
          l({ lines: ["a", "b"] });
          l({ status: "running" });
          l({ status: "ended", error: "bye" });
        });
        return () => void left++;
      },
    };
    const src = createPodSource(fakes(() => ({}), { logs }).deps);
    const out: LogMessage[] = [];
    for await (const m of src.streams!.logs!({ context: "dev", namespace: "apps", pod: "api-1" }, config(""), createTestSourceCtx()) as AsyncIterable<LogMessage>) out.push(m);
    expect(out).toEqual([{ lines: ["a", "b"] }, { status: "running" }, { status: "ended", error: "bye" }]);
    expect(left).toBe(1);
  });

  test("log stream ends on abort and leaves; a bad target is refused", async () => {
    let left = 0;
    const logs: PodSourceDeps["logs"] = { subscribe: () => () => void left++ };
    const src = createPodSource(fakes(() => ({}), { logs }).deps);
    const ac = new AbortController();
    const ctx = { ...createTestSourceCtx(), signal: ac.signal };
    setTimeout(() => ac.abort(), 10);
    const out: unknown[] = [];
    for await (const m of src.streams!.logs!({ context: "dev", namespace: "apps", pod: "api-1", tail: 10 }, config(""), ctx)) out.push(m);
    expect(out).toEqual([]);
    expect(left).toBe(1);
    await expect(src.streams!.logs!({ context: "dev", namespace: "Bad_NS", pod: "api-1" }, config(""), createTestSourceCtx())[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      message: "Invalid pod, context or namespace.",
    });
  });
});
