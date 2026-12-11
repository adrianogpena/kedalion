import type { LinkPod } from "./types";

/** Drops the generated tail of a pod name (`-<replicaset hash>-<id>`), then a trailing `-<digits>`. */
export const workloadName = (name: string): string => name.replace(/-[a-z0-9]{5,10}-[a-z0-9]{5}$/, "").replace(/-\d+$/, "");

/** `<context>/<namespace>/<workload>`. */
export function podIdOf(p: Pick<LinkPod, "context" | "namespace" | "name">): string {
  return `${p.context}/${p.namespace}/${workloadName(p.name)}`;
}

/** Normalises an id stored with a full pod name. */
export function normPodId(id: string): string {
  const i = id.lastIndexOf("/");
  return i < 0 ? id : `${id.slice(0, i + 1)}${workloadName(id.slice(i + 1))}`;
}
