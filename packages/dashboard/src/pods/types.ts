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
/** One tracked line: a context, a namespace and a full or partial pod name. */
export interface PodEntry {
  context: string;
  namespace: string;
  pod: string;
}
export interface PodRow {
  entry: PodEntry;
  pod: Pod | undefined;
}
