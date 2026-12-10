import { spawn, type Child } from "@kedalion/proc";
import { NAME_RE } from "./validate";

/** The proxy cannot start, died or cannot be reached: the caller falls back to CLI `kubectl get`. */
export class ProxyUnavailable extends Error {}

/** The cluster answered with an HTTP error; a real error, never a fallback. */
export class ProxyHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export const START_TIMEOUT_MS = 10_000;
export const IDLE_MS = 5 * 60_000;
export const REQUEST_TIMEOUT_MS = 30_000;
const MAX_EXITS = 3;
const EXIT_WINDOW_MS = 60_000;

const ACCEPT_PATHS = [
  "^/api/v1/namespaces$",
  "^/api/v1/namespaces/[^/]+/(pods|events)(/[^/]+)?$",
  "^/apis/networking\\.k8s\\.io/v1/namespaces/[^/]+/ingresses$",
  "^/apis/metrics\\.k8s\\.io/v1beta1/namespaces/[^/]+/pods(/[^/]+)?$",
].join("|");

const checked = (value: string, what: string): string => {
  if (typeof value !== "string" || !NAME_RE.test(value)) throw new Error(`Invalid ${what} name.`);
  return value;
};

/** API paths of the proxied reads; every name is validated first. */
export const kubePaths = {
  namespaces: () => "/api/v1/namespaces",
  pods: (ns: string) => `/api/v1/namespaces/${checked(ns, "namespace")}/pods`,
  pod: (ns: string, pod: string) => `${kubePaths.pods(ns)}/${checked(pod, "pod")}`,
  ingresses: (ns: string) => `/apis/networking.k8s.io/v1/namespaces/${checked(ns, "namespace")}/ingresses`,
  podEvents: (ns: string, pod: string) =>
    `/api/v1/namespaces/${checked(ns, "namespace")}/events?fieldSelector=${encodeURIComponent(`involvedObject.name=${checked(pod, "pod")},involvedObject.kind=Pod`)}`,
  podMetrics: (ns: string, pod: string) => `/apis/metrics.k8s.io/v1beta1/namespaces/${checked(ns, "namespace")}/pods/${checked(pod, "pod")}`,
};

const REASONS: Record<number, string> = { 400: "BadRequest", 401: "Unauthorized", 403: "Forbidden", 404: "NotFound", 408: "Timeout", 429: "TooManyRequests", 500: "InternalError", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout" };

/** An error message in kubectl's wording, so the pods error classifier maps it like a kubectl failure. */
export function httpErrorMessage(status: number, body: string): string {
  let reason: unknown;
  let message: unknown;
  try {
    ({ reason, message } = JSON.parse(body) as { reason?: unknown; message?: unknown });
  } catch {
    // A non-JSON body is used as is.
  }
  const label = typeof reason === "string" && reason ? reason : (REASONS[status] ?? String(status));
  const detail = typeof message === "string" && message ? message : body.trim().slice(0, 300);
  return `Error from server (${label}): ${detail || label}`;
}

/** The port of `Starting to serve on 127.0.0.1:PORT`, or undefined. */
export function parseProxyPort(out: string): number | undefined {
  const m = /Starting to serve on (?:127\.0\.0\.1|localhost|\[::1\]):(\d+)\s/.exec(out);
  return m ? Number(m[1]) : undefined;
}

export interface KubeProxyOptions {
  spawn?: typeof spawn;
  fetch?: (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<Response>;
  startTimeoutMs?: number;
  idleMs?: number;
  now?: () => number;
}

interface Entry {
  child: Child;
  base: Promise<string>;
  timer?: ReturnType<typeof setTimeout>;
  dropped?: boolean;
}

export interface KubeProxy {
  /** Whether a child runs or starts for `context`. */
  has(context: string): boolean;
  /** The loopback base URL of the context's proxy; concurrent callers share one start. */
  start(context: string): Promise<string>;
  /** GETs `path` (from `kubePaths`) and parses the JSON; `ProxyUnavailable` on a connection problem, `ProxyHttpError` on an API error. */
  get(context: string, path: string, signal?: AbortSignal, timeoutMs?: number): Promise<unknown>;
  stop(context: string): void;
  /** Clears the restart limit (manual refresh or resume). */
  reset(context: string): void;
  stopAll(): void;
}

/** One `kubectl proxy` child per context, started on use, restarted after an exit (3 exits in 60 s stop it until `reset`), stopped after 5 idle minutes. The port is never logged. */
export function createKubeProxy(opts: KubeProxyOptions = {}): KubeProxy {
  const spawnFn = opts.spawn ?? spawn;
  const fetchFn = opts.fetch ?? ((url, init) => fetch(url, init));
  const startTimeout = opts.startTimeoutMs ?? START_TIMEOUT_MS;
  const idleMs = opts.idleMs ?? IDLE_MS;
  const now = opts.now ?? Date.now;
  const entries = new Map<string, Entry>();
  const exits = new Map<string, number[]>();

  function drop(context: string, entry: Entry, counted: boolean): void {
    if (entry.dropped) return;
    entry.dropped = true;
    clearTimeout(entry.timer);
    if (entries.get(context) === entry) entries.delete(context);
    if (counted) exits.set(context, [...(exits.get(context) ?? []).filter((t) => now() - t < EXIT_WINDOW_MS), now()]);
    void entry.child.kill().catch(() => {});
  }

  function touch(context: string, entry: Entry): void {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => drop(context, entry, false), idleMs);
    (entry.timer as { unref?: () => void }).unref?.();
  }

  function acquire(context: string): Entry {
    let entry = entries.get(context);
    if (!entry) {
      if ((exits.get(context) ?? []).filter((t) => now() - t < EXIT_WINDOW_MS).length >= MAX_EXITS) throw new ProxyUnavailable("kubectl proxy keeps exiting.");
      const child = spawnFn("kubectl", [`--context=${context}`, "proxy", "--port=0", "--address=127.0.0.1", "--reject-methods=^(POST|PUT|PATCH|DELETE)$", `--accept-paths=${ACCEPT_PATHS}`]);
      const base = new Promise<string>((resolve, reject) => {
        let seen = "";
        const timer = setTimeout(() => reject(new ProxyUnavailable("kubectl proxy did not start in time.")), startTimeout);
        const off = child.stdout.onData((chunk) => {
          seen += chunk;
          const port = parseProxyPort(seen);
          if (port === undefined) return;
          clearTimeout(timer);
          off();
          resolve(`http://127.0.0.1:${port}`);
        });
        child.onExit(() => {
          clearTimeout(timer);
          reject(new ProxyUnavailable("kubectl proxy exited before it started."));
        });
      });
      const created: Entry = { child, base };
      entry = created;
      entries.set(context, created);
      base.catch(() => drop(context, created, true));
      child.onExit(() => drop(context, created, true));
    }
    touch(context, entry);
    return entry;
  }

  return {
    has: (context) => entries.has(context),
    start: (context) => acquire(context).base,
    async get(context, path, signal, timeoutMs = REQUEST_TIMEOUT_MS) {
      const entry = acquire(context);
      const timeout = AbortSignal.timeout(timeoutMs);
      let status: number;
      let body: string;
      try {
        const res = await fetchFn((await entry.base) + path, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: { accept: "application/json" } });
        status = res.status;
        body = await res.text();
      } catch (err) {
        if (signal?.aborted) throw err;
        if (timeout.aborted) throw new Error("The cluster did not answer: the request timed out.");
        throw err instanceof ProxyUnavailable ? err : new ProxyUnavailable(String((err as Error)?.message ?? err));
      }
      touch(context, entry);
      if (status < 200 || status >= 300) throw new ProxyHttpError(status, httpErrorMessage(status, body));
      try {
        return JSON.parse(body);
      } catch {
        throw new Error("The cluster returned an invalid response.");
      }
    },
    stop(context) {
      const entry = entries.get(context);
      if (entry) drop(context, entry, false);
    },
    reset: (context) => void exits.delete(context),
    stopAll() {
      for (const [context, entry] of [...entries]) drop(context, entry, false);
    },
  };
}

export const kubeProxy = createKubeProxy();
