import type { Pod, PodCluster, PodEvent } from "./types";

export interface PodWatch {
  /** Compares one successfully fetched cluster; the first call of a cluster (or after its patterns changed) is silent. */
  update(cluster: PodCluster, pods: readonly Pod[]): PodEvent[];
  /** Forgets a cluster. */
  reset(cluster: string): void;
}

interface PodState {
  restarts: number;
  healthy: boolean;
  status: string;
  crashing: boolean;
}

const IMAGE_ERROR = /ImagePullBackOff|ErrImagePull|InvalidImageName/;

export function createPodWatch(): PodWatch {
  const clusters = new Map<string, { patterns: string; pods: Map<string, PodState> }>();

  return {
    update(cluster, pods) {
      const id = `${cluster.context}/${cluster.namespace}`;
      const patterns = JSON.stringify(cluster.patterns);
      const old = clusters.get(id);
      const primed = !!old && old.patterns === patterns;
      const prevPods = primed ? old.pods : new Map<string, PodState>();
      const next = new Map<string, PodState>();
      clusters.set(id, { patterns, pods: next });
      const out: PodEvent[] = [];
      const push = (heading: PodEvent["heading"], name: string, detail = "") => {
        out.push({ heading, line: `${id}/${name}${detail ? ` (${detail})` : ""}` });
      };

      for (const pod of pods) {
        const prev = prevPods.get(pod.name);
        const state: PodState = { restarts: pod.restarts, healthy: pod.healthy, status: pod.status, crashing: prev?.crashing ?? false };
        next.set(pod.name, state);
        if (!primed) continue;
        if (!prev) {
          if (pod.healthy) push("Running", pod.name);
          continue;
        }
        const restarted = pod.restarts > prev.restarts;
        if (restarted && pod.lastReason === "OOMKilled") push("Killed", pod.name, "OOMKilled");
        else if ((restarted || (pod.status === "CrashLoopBackOff" && prev.status !== "CrashLoopBackOff")) && !prev.crashing) {
          push("CrashLoop", pod.name, `${pod.restarts} restarts`);
        }
        if (restarted || pod.status === "CrashLoopBackOff") state.crashing = true;
        else if (pod.healthy) state.crashing = false;
        if (IMAGE_ERROR.test(pod.status) && !IMAGE_ERROR.test(prev.status)) push("Image error", pod.name, pod.status);
        if (!prev.healthy && pod.healthy) push("Running", pod.name);
      }
      if (primed) for (const name of prevPods.keys()) if (!next.has(name)) push("Killed", name, "Deleted");
      return out;
    },
    reset(cluster) {
      clusters.delete(cluster);
    },
  };
}
