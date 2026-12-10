import { spawn, type Child } from "@kedalion/proc";
import { validContext, validNamespace, validPod } from "./validate";

export const MAX_LINES = 5000;
export const DEFAULT_TAIL = 500;
export const GRACE_MS = 10_000;
export const STALE_MS = 120_000;

export type LogStatus = "running" | "restarting" | "ended";
export type LogMessage = { lines: string[] } | { status: LogStatus; error?: string };
export type LogListener = (message: LogMessage) => void;

export interface PodLogTarget {
  context: string;
  namespace: string;
  pod: string;
}

/** The target when the context, namespace and pod pass the `kube` validators, else null (`Invalid pod, context or namespace.`). */
export function validateTarget(t: Partial<Record<keyof PodLogTarget, unknown>>): PodLogTarget | null {
  const { context, namespace, pod } = t;
  if (!validContext(context) || !validNamespace(namespace) || !validPod(pod)) return null;
  return { context, namespace, pod } as PodLogTarget;
}

/** 0-5000, default 500; out of range is clamped. */
export function parseTail(raw: unknown): number {
  const n = Number(raw);
  if (raw === null || raw === undefined || raw === "" || !Number.isFinite(n)) return DEFAULT_TAIL;
  return Math.min(MAX_LINES, Math.max(0, Math.trunc(n)));
}

export interface PodLogHubOptions {
  spawn?: typeof spawn;
  graceMs?: number;
  staleMs?: number;
  maxLines?: number;
}

export interface PodLogHub {
  /** Sends the buffered lines, then live messages; the returned function leaves. */
  subscribe(target: PodLogTarget, tail: number, listener: LogListener): () => void;
  /** Number of running `kubectl logs -f` children. */
  active(): number;
  stopAll(): void;
}

interface Entry {
  key: string;
  target: PodLogTarget;
  buffer: string[];
  listeners: Set<LogListener>;
  child: Child | null;
  status: LogStatus;
  generation: number;
  graceTimer: ReturnType<typeof setTimeout> | null;
  staleTimer: ReturnType<typeof setTimeout> | null;
}

/** One `kubectl logs -f` child per pod shared by its listeners; the lines live in memory only. */
export function createPodLogHub(opts: PodLogHubOptions = {}): PodLogHub {
  const spawnFn = opts.spawn ?? spawn;
  const graceMs = opts.graceMs ?? GRACE_MS;
  const staleMs = opts.staleMs ?? STALE_MS;
  const maxLines = opts.maxLines ?? MAX_LINES;
  const entries = new Map<string, Entry>();

  const broadcast = (e: Entry, m: LogMessage) => {
    for (const l of [...e.listeners]) l(m);
  };
  const setStatus = (e: Entry, status: LogStatus, error?: string) => {
    e.status = status;
    broadcast(e, error ? { status, error } : { status });
  };
  function stopChild(e: Entry): void {
    e.generation++;
    if (e.staleTimer) clearTimeout(e.staleTimer);
    e.staleTimer = null;
    const c = e.child;
    e.child = null;
    void c?.kill().catch(() => {});
  }
  function drop(e: Entry): void {
    stopChild(e);
    if (e.graceTimer) clearTimeout(e.graceTimer);
    entries.delete(e.key);
  }
  function armWatchdog(e: Entry, generation: number): void {
    if (e.staleTimer) clearTimeout(e.staleTimer);
    e.staleTimer = setTimeout(() => {
      if (e.generation !== generation) return;
      stopChild(e);
      setStatus(e, "restarting");
      start(e, 0, "--since=2m");
    }, staleMs);
  }

  function start(e: Entry, tail: number, since?: string): void {
    const { context, namespace, pod } = e.target;
    const child = spawnFn("kubectl", ["--context", context, "logs", "-f", pod, "-n", namespace, "--all-containers=true", since ?? `--tail=${tail}`]);
    if (child.error) {
      setStatus(e, "ended", child.error.message);
      return;
    }
    const generation = ++e.generation;
    e.child = child;
    if (e.status !== "running") setStatus(e, "running");
    armWatchdog(e, generation);

    let rest = "";
    let errText = "";
    child.stdout.onData((chunk) => {
      if (e.generation !== generation) return;
      const parts = (rest + chunk).split(/\r?\n/);
      rest = parts.pop() ?? "";
      if (!parts.length) return;
      armWatchdog(e, generation);
      e.buffer.push(...parts);
      if (e.buffer.length > maxLines) e.buffer.splice(0, e.buffer.length - maxLines);
      broadcast(e, { lines: parts });
    });
    child.stderr.onData((chunk) => {
      errText = (errText + chunk).slice(-500);
    });
    child.onExit((code) => {
      if (e.generation !== generation) return;
      if (rest) {
        e.buffer.push(rest);
        broadcast(e, { lines: [rest] });
      }
      e.child = null;
      if (e.staleTimer) clearTimeout(e.staleTimer);
      e.staleTimer = null;
      setStatus(e, "ended", code !== 0 ? errText.trim() || `kubectl exited with ${code}` : undefined);
    });
  }

  return {
    subscribe(target, tail, listener) {
      const key = `${target.context}/${target.namespace}/${target.pod}`;
      let e = entries.get(key);
      if (!e) {
        e = { key, target, buffer: [], listeners: new Set(), child: null, status: "running", generation: 0, graceTimer: null, staleTimer: null };
        entries.set(key, e);
      }
      if (e.graceTimer) clearTimeout(e.graceTimer);
      e.graceTimer = null;
      const buffered = tail > 0 ? e.buffer.slice(-tail) : [];
      if (buffered.length) listener({ lines: buffered });
      if (!e.child) start(e, buffered.length ? 0 : tail);
      listener({ status: e.status });
      e.listeners.add(listener);
      const entry = e;
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size === 0 && !entry.graceTimer) entry.graceTimer = setTimeout(() => drop(entry), graceMs);
      };
    },
    active: () => [...entries.values()].filter((e) => e.child).length,
    stopAll() {
      for (const e of [...entries.values()]) drop(e);
    },
  };
}

export const kubeLogs = createPodLogHub();
