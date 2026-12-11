import { describe, expect, test } from "bun:test";
import {
  classifyKubeError,
  containerState,
  createPodWatch,
  mapPods,
  parseEntries,
  parseMetrics,
  parsePodClusters,
  podConfigMaps,
  podFields,
  podOverview,
  podRows,
  podStatus,
  readContexts,
  readyTone,
  restartsTone,
  sanitizePod,
  type Pod,
  type PodCluster,
} from "../../src/ext/g13";

const cluster: PodCluster = { context: "dev", namespace: "apps", patterns: ["api", "web"] };

const podsJson = {
  items: [
    {
      metadata: { name: "api-7d9f-abc", labels: { app: "api" } },
      spec: { containers: [{ image: "reg/api:1" }, { image: "reg/side:2" }] },
      status: {
        phase: "Running",
        startTime: "2026-01-01T10:00:00Z",
        containerStatuses: [
          { ready: true, restartCount: 2, lastState: { terminated: { finishedAt: "2026-01-02T00:00:00Z" } }, state: { running: {} } },
          { ready: true, restartCount: 1, lastState: { terminated: { finishedAt: "2026-01-03T00:00:00Z", reason: "Error" } }, state: { running: {} } },
        ],
      },
    },
    {
      metadata: { name: "Web-1" },
      spec: { containers: [{ image: "reg/web:1" }] },
      status: { phase: "Running", containerStatuses: [{ ready: false, restartCount: 5, state: { waiting: { reason: "CrashLoopBackOff" } } }] },
    },
    { metadata: { name: "db-0" }, status: { phase: "Running" } },
    { metadata: { name: "api-job" }, status: { phase: "Succeeded", containerStatuses: [{ ready: false, state: { terminated: { reason: "Completed" } } }] } },
  ],
};

describe("parsePodClusters", () => {
  test("parses lines, splits, skips comments and malformed lines", () => {
    expect(parsePodClusters("dev apps api,Web\n# note\n\nbad\nprod ns-1 x")).toEqual([
      { context: "dev", namespace: "apps", patterns: ["api", "web"] },
      { context: "prod", namespace: "ns-1", patterns: ["x"] },
    ]);
  });
  test("rejects an invalid namespace", () => {
    expect(parsePodClusters("dev Bad;ns api")).toEqual([]);
  });
  test("same cluster on two lines is one cluster", () => {
    expect(parsePodClusters("dev apps a\nprod x b\ndev apps c")).toEqual([
      { context: "dev", namespace: "apps", patterns: ["a", "c"] },
      { context: "prod", namespace: "x", patterns: ["b"] },
    ]);
  });
  test("fields", () => {
    expect(podFields().map((f) => f.key)).toEqual(["clusters", "refreshSec", "showHealthy", "notify"]);
    expect(podFields()[3]?.aliases).toEqual(["notifyHealth"]);
  });
});

describe("mapPods", () => {
  const pods = mapPods(podsJson, cluster);
  test("keeps only tracked pods", () => {
    expect(pods.map((p) => p.name)).toEqual(["api-7d9f-abc", "Web-1", "api-job"]);
  });
  test("healthy pod, optional fields", () => {
    expect(pods[0]).toMatchObject({ status: "Running", tone: "ok", healthy: true, ready: "2/2", restarts: 3, lastRestartAt: "2026-01-03T00:00:00Z", lastReason: "Error", cluster: "dev/apps", images: ["reg/api:1", "reg/side:2"] });
    expect("lastRestartAt" in pods[1]!).toBe(false);
    expect("lastReason" in pods[1]!).toBe(false);
    expect("startedAt" in pods[1]!).toBe(false);
  });
  test("waiting reason is the status", () => {
    expect(pods[1]).toMatchObject({ status: "CrashLoopBackOff", tone: "err", healthy: false, ready: "0/1", restarts: 5 });
  });
  test("Completed is muted", () => {
    expect(pods[2]).toMatchObject({ status: "Completed", tone: "muted", healthy: false });
  });
  test("urls from ingresses", () => {
    const ingress = {
      items: [
        {
          spec: {
            tls: [{ hosts: ["api.example.com"] }],
            rules: [
              { host: "api.example.com", http: { paths: [{ path: "/", backend: { service: { name: "api" } } }] } },
              { host: "other.example.com", http: { paths: [{ path: "/x(/|$)(.*)", backend: { service: { name: "Web" } } }] } },
              { host: "plain.example.com", http: { paths: [{ path: "/v1", backend: { service: { name: "api" } } }] } },
              { host: "no.example.com", http: { paths: [{ path: "/", backend: { service: { name: "zzz" } } }] } },
            ],
          },
        },
      ],
    };
    const mapped = mapPods(podsJson, cluster, ingress);
    expect(mapped[0]?.urls).toEqual(["https://api.example.com", "http://plain.example.com/v1"]);
    expect(mapped[1]?.urls).toEqual(["http://other.example.com/x"]);
  });
});

describe("podRows", () => {
  const pods = mapPods(podsJson, cluster);
  test("a pod matched twice is listed once, empty entries get a row", () => {
    const entries = parseEntries("dev apps api,api-7d,zzz");
    expect(podRows(entries, pods).map((r) => [r.entry.pod, r.pod?.name])).toEqual([
      ["api", "api-7d9f-abc"],
      ["api", "api-job"],
      ["zzz", undefined],
    ]);
  });
  test("entry order and split", () => {
    expect(parseEntries("dev apps a,b\n\nbad\nprod ns-1 x")).toEqual([
      { context: "dev", namespace: "apps", pod: "a" },
      { context: "dev", namespace: "apps", pod: "b" },
      { context: "prod", namespace: "ns-1", pod: "x" },
    ]);
  });
});

describe("podStatus", () => {
  const running = (ready: boolean[]) => ({
    spec: { containers: ready.map(() => ({})) },
    status: { phase: "Running", containerStatuses: ready.map((r) => ({ ready: r, restartCount: 1, state: { running: {} } })) },
  });
  test("running", () => {
    expect(podStatus(running([true, true]))).toEqual({ text: "Running", tone: "ok" });
    expect(podStatus(running([true, false]))).toEqual({ text: "Running", tone: "warn" });
  });
  test("init states", () => {
    const wait = { status: { phase: "Pending", initContainerStatuses: [{ state: { waiting: { reason: "PodInitializing" } } }] } };
    expect(podStatus(wait)).toEqual({ text: "Init:0/1", tone: "warn" });
    const reason = { status: { phase: "Pending", initContainerStatuses: [{ state: { waiting: { reason: "ImagePullBackOff" } } }] } };
    expect(podStatus(reason)).toEqual({ text: "Init:ImagePullBackOff", tone: "err" });
    const code = { status: { phase: "Pending", initContainerStatuses: [{ state: { terminated: { exitCode: 3 } } }] } };
    expect(podStatus(code).text).toBe("Init:ExitCode:3");
    const sig = { status: { phase: "Pending", initContainerStatuses: [{ state: { terminated: { exitCode: 3, signal: 9 } } }] } };
    expect(podStatus(sig).text).toBe("Init:Signal:9");
  });
  test("Terminating and NodeLost", () => {
    expect(podStatus({ ...running([true]), metadata: { deletionTimestamp: "x" } })).toEqual({ text: "Terminating", tone: "warn" });
    const lost = { metadata: { deletionTimestamp: "x" }, status: { phase: "Running", reason: "NodeLost" } };
    expect(podStatus(lost)).toEqual({ text: "Unknown", tone: "info" });
  });
  test("Completed with a running ready container is Running", () => {
    const pod = {
      spec: { containers: [{}, {}] },
      status: { phase: "Running", containerStatuses: [{ ready: true, state: { running: {} } }, { ready: false, state: { terminated: { reason: "Completed", exitCode: 0 } } }] },
    };
    expect(podStatus(pod).text).toBe("Running");
  });
  test("unknown phase is info; completed is muted", () => {
    expect(podStatus({ status: { phase: "Odd" } })).toEqual({ text: "Odd", tone: "info" });
    expect(podStatus({ status: { phase: "Succeeded" } })).toEqual({ text: "Succeeded", tone: "muted" });
  });
  test("tones", () => {
    expect(readyTone(2, 2)).toBe("ok");
    expect(readyTone(0, 2)).toBe("err");
    expect(readyTone(1, 2)).toBe("warn");
    expect(restartsTone(0)).toBe("muted");
    expect(restartsTone(3)).toBe("warn");
    expect(restartsTone(6)).toBe("err");
    expect(containerState({ state: { terminated: { exitCode: 1 } } }).tone).toBe("err");
    expect(containerState({ state: { terminated: { exitCode: 0 } } }).tone).toBe("muted");
  });
});

describe("classifyKubeError", () => {
  const code = (s: string) => classifyKubeError(s).class;
  test("known failures", () => {
    expect(code("'az' is not recognized as an internal or external command")).toBe("missingBinary");
    expect(code("AADSTS70043: token expired, run az login")).toBe("azureLogin");
    expect(code("error: You must be logged in to the server (Unauthorized)")).toBe("credentialsRejected");
    expect(code("pods is forbidden: User cannot list resource")).toBe("forbidden");
    expect(code('Error from server (NotFound): pods "x" not found')).toBe("notfound");
    expect(code("Unable to connect to the server: dial tcp 1.2.3.4:443")).toBe("unreachable");
    expect(code("operation timed out")).toBe("timeout");
  });
  test("azure wins over unauthorized; login flag", () => {
    expect(code("Unauthorized: please az login")).toBe("azureLogin");
    expect(classifyKubeError("az login").login).toBe(true);
    expect(classifyKubeError("Unauthorized").login).toBe(true);
    expect(classifyKubeError("forbidden").login).toBe(false);
  });
  test("raw keeps the first line, capped", () => {
    expect(classifyKubeError("\nerror: boom\nmore")).toEqual({ class: "raw", message: "boom", login: false });
    expect(classifyKubeError("x".repeat(400)).message).toHaveLength(300);
    expect(classifyKubeError("").message).toBe("The command failed without a message.");
  });
});

describe("createPodWatch", () => {
  const pod = (name: string, over: Partial<Pod> = {}): Pod => ({
    cluster: "dev/apps", context: "dev", namespace: "apps", name, status: "Running", tone: "ok", healthy: true, ready: "1/1", restarts: 0, images: [], labels: {}, urls: [], ...over,
  });
  const c: PodCluster = { context: "dev", namespace: "apps", patterns: ["a"] };

  test("first update is silent; CrashLoop once per loop until healthy", () => {
    const w = createPodWatch();
    expect(w.update(c, [pod("a-1")])).toEqual([]);
    expect(w.update(c, [pod("a-1", { restarts: 1 })])).toEqual([{ heading: "CrashLoop", line: "dev/apps/a-1 (1 restarts)" }]);
    expect(w.update(c, [pod("a-1", { restarts: 2, status: "CrashLoopBackOff", healthy: false })])).toEqual([]);
    expect(w.update(c, [pod("a-1", { restarts: 2 })])).toEqual([{ heading: "Running", line: "dev/apps/a-1" }]);
    expect(w.update(c, [pod("a-1", { restarts: 3 })])).toEqual([{ heading: "CrashLoop", line: "dev/apps/a-1 (3 restarts)" }]);
  });

  test("OOMKilled, Deleted, new healthy pod, image error", () => {
    const w = createPodWatch();
    w.update(c, [pod("a-1"), pod("a-2")]);
    expect(w.update(c, [pod("a-1", { restarts: 1, lastReason: "OOMKilled" }), pod("a-2")])).toEqual([{ heading: "Killed", line: "dev/apps/a-1 (OOMKilled)" }]);
    expect(w.update(c, [pod("a-1", { restarts: 1 }), pod("a-3")])).toEqual([
      { heading: "Running", line: "dev/apps/a-3" },
      { heading: "Killed", line: "dev/apps/a-2 (Deleted)" },
    ]);
    expect(w.update(c, [pod("a-1", { restarts: 1 }), pod("a-3", { status: "ErrImagePull", healthy: false })])).toEqual([
      { heading: "Image error", line: "dev/apps/a-3 (ErrImagePull)" },
    ]);
  });

  test("a changed pattern list resets silently; reset forgets", () => {
    const w = createPodWatch();
    w.update(c, [pod("a-1")]);
    const changed = { ...c, patterns: ["a", "b"] };
    expect(w.update(changed, [pod("a-1", { restarts: 5 }), pod("b-1")])).toEqual([]);
    expect(w.update(changed, [pod("a-1", { restarts: 6 }), pod("b-1")])).toHaveLength(1);
    w.reset("dev/apps");
    expect(w.update(changed, [pod("a-1", { restarts: 9 })])).toEqual([]);
  });
});

describe("detail", () => {
  const pod = {
    metadata: {
      name: "api-1",
      creationTimestamp: "2026-01-01T00:00:00Z",
      labels: { app: "api" },
      annotations: { "kubectl.kubernetes.io/last-applied-configuration": "{}", note: "x" },
      managedFields: [{ manager: "k" }],
      ownerReferences: [{ kind: "ReplicaSet", name: "api-rs", controller: true }],
    },
    spec: {
      nodeName: "node-1",
      initContainers: [{ name: "init", image: "i:1" }],
      containers: [
        { name: "a", image: "a:1", resources: { requests: { cpu: "100m", memory: "64Mi" }, limits: { cpu: "1", memory: "128Mi" } } },
        { name: "b", image: "b:1", resources: { requests: { cpu: "200m", memory: "64Mi" } } },
      ],
    },
    status: {
      phase: "Running",
      podIP: "10.0.0.1",
      hostIP: "10.0.0.2",
      qosClass: "Burstable",
      conditions: [{ type: "Ready", status: "True", lastTransitionTime: "t" }],
      initContainerStatuses: [{ name: "init", ready: true, state: { terminated: { exitCode: 0, reason: "Completed" } } }],
      containerStatuses: [
        { name: "a", ready: true, restartCount: 1, state: { running: {} }, lastState: { terminated: { reason: "OOMKilled", exitCode: 137, finishedAt: "f" } } },
        { name: "b", ready: false, restartCount: 0, state: { waiting: { reason: "X", message: "msg" } } },
      ],
    },
  };

  test("sanitizePod drops managedFields and last-applied without mutating", () => {
    const clean = sanitizePod(pod) as any;
    expect((clean.metadata as any).managedFields).toBeUndefined();
    expect(clean.metadata.annotations).toEqual({ note: "x" });
    expect(pod.metadata.managedFields).toHaveLength(1);
  });

  test("parseMetrics converts units", () => {
    const u = parseMetrics({ containers: [{ name: "a", usage: { cpu: "250m", memory: "1Mi" } }, { name: "b", usage: { cpu: "500000u", memory: "1Gi" } }] });
    expect(u?.containers.a).toEqual({ cpu: 0.25, memory: 2 ** 20 });
    expect(u?.cpu).toBeCloseTo(0.75);
    expect(parseMetrics({})).toBeUndefined();
  });

  test("podOverview", () => {
    const o = podOverview(pod, { containers: [{ name: "a", usage: { cpu: "10m", memory: "1Mi" } }] }, { items: [{ reason: "Old", lastTimestamp: "2026-01-01T00:00:00Z" }, { reason: "New", lastTimestamp: "2026-01-02T00:00:00Z" }] }, Date.parse("2026-01-01T00:01:00Z")) as any;
    expect(o).toMatchObject({ ageMs: 60000, node: "node-1", podIP: "10.0.0.1", owner: "ReplicaSet/api-rs", status: "X", tone: "info", annotations: { note: "x" } });
    expect(o.events.map((e: any) => e.reason)).toEqual(["New", "Old"]);
    expect(o.containers.map((c: any) => [c.name, c.init])).toEqual([["init", true], ["a", false], ["b", false]]);
    expect(o.containers[1]).toMatchObject({ state: "Running", tone: "ok", restarts: 1, lastTerminated: { reason: "OOMKilled", exitCode: 137 }, usage: { cpu: 0.01 } });
    expect(o.containers[2]).toMatchObject({ state: "X", message: "msg", tone: "warn" });
    expect(o.totals.requests.cpu).toBeCloseTo(0.3);
    expect(o.totals.limits).toEqual({ cpu: 0, memory: 0 });
    expect(podOverview(pod, undefined, undefined, 0).totals).not.toHaveProperty("usage");
  });

  test("podConfigMaps collects volumes, env and envFrom", () => {
    expect(
      podConfigMaps({
        spec: {
          volumes: [{ configMap: { name: "cfg-a" } }, { secret: { secretName: "s" } }, { projected: { sources: [{ configMap: { name: "cfg-b" } }] } }],
          containers: [{ envFrom: [{ configMapRef: { name: "cfg-c" } }], env: [{ valueFrom: { configMapKeyRef: { name: "cfg-a" } } }] }],
        },
      }),
    ).toEqual(["cfg-a", "cfg-b", "cfg-c"]);
  });

  test("readContexts", () => {
    expect(readContexts({ contexts: [{ name: "a", context: { namespace: "ns" } }, { name: "b" }, { x: 1 }], "current-context": "a" })).toEqual({
      contexts: [{ name: "a", namespace: "ns" }, { name: "b" }],
      current: "a",
    });
    expect(readContexts(null)).toEqual({ contexts: [] });
  });
});
