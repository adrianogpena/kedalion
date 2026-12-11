// g13: Pods rules (pure). Spec: dashboard.md L175-176, L179-182, L187. OLD: kedalion/packages/view-grid/src/panels/pods/{model,status,detail,kube-errors}.ts.
// Code goes in ../pods/.
import { notImplemented } from "../skeleton";
import type { PanelField } from "../types";

export type PodTone = "ok" | "warn" | "err" | "muted" | "info";
export interface Pod {
  /** `<context>/<namespace>`. */
  cluster: string;
  context: string;
  namespace: string;
  name: string;
  status: string;
  tone: PodTone;
  healthy: boolean;
  /** `r/t`. */
  ready: string;
  restarts: number;
  lastRestartAt?: string;
  lastReason?: string;
  startedAt?: string;
  images: string[];
  labels: Record<string, string>;
  urls: string[];
}
/** One distinct (context, namespace) of a config. */
export interface PodCluster {
  context: string;
  namespace: string;
  patterns: string[];
}
export type KubeErrorClass = "missingBinary" | "azureLogin" | "credentialsRejected" | "forbidden" | "notfound" | "timeout" | "unreachable" | "raw";
export interface PodEvent {
  heading: "CrashLoop" | "Running" | "Killed" | "Image error";
  line: string;
}

/** `clusters` (with `showHealthy`, `refreshSec`, `notify` aliased `notifyHealth`). */
export function podFields(): PanelField[] {
  return notImplemented("g13");
}
/** Distinct clusters of the config text, in entry order. */
export function parsePodClusters(_text: string): PodCluster[] {
  return notImplemented("g13");
}
/** Pods of a `PodList` that match a pattern; `ingresses` is the raw ingress list or undefined. */
export function mapPods(_list: unknown, _cluster: PodCluster, _ingresses?: unknown): Pod[] {
  return notImplemented("g13");
}
export function classifyKubeError(_stderr: string): { class: KubeErrorClass; message: string; login: boolean } {
  return notImplemented("g13");
}
export interface PodWatch {
  /** Compares one successfully fetched cluster; the first call of a cluster (or after its patterns changed) is silent. */
  update(cluster: PodCluster, pods: readonly Pod[]): PodEvent[];
  /** Forgets a cluster. */
  reset(cluster: string): void;
}
export function createPodWatch(): PodWatch {
  return notImplemented("g13");
}
/** Pod JSON without managedFields and the last-applied annotation. */
export function sanitizePod(_json: unknown): unknown {
  return notImplemented("g13");
}
/** Overview tab model (L187) from pod JSON, metrics JSON (or undefined) and the event list. */
export function podOverview(_json: unknown, _metrics: unknown, _events: unknown, _now: number): Record<string, unknown> {
  return notImplemented("g13");
}
/** Names of the ConfigMaps a pod mounts or references. */
export function podConfigMaps(_json: unknown): string[] {
  return notImplemented("g13");
}
/** `readContexts` of `kubectl config view -o json`. */
export function readContexts(_json: unknown): { contexts: { name: string; namespace?: string }[]; current?: string } {
  return notImplemented("g13");
}
