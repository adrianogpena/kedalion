// g14: Pods source, actions, logs; Containers. Spec: dashboard.md L177-179, L182-186, L189-196. OLD: kedalion/packages/view-grid/src/panels/pods/server.ts,
// panels/containers/{model,server}.ts. Code goes in ../pods-source/ and ../containers/.
import { createContainersSource, containerKinds as kinds } from "../containers/source";
import { createPodSource, podKinds as podPanelKinds } from "../pods-source/source";
import type { DashboardSource, PanelKind } from "../types";

export { createPodSource, type PodSourceDeps, type PodsConfig, type PodsData, type PodClusterState } from "../pods-source/source";
export { createContainersSource, type ContainersConfig, type ContainersData } from "../containers/source";

/** `pods`: data `{clusters: [{context, namespace, error?: {class, message, login}}], pods: Pod[]}`. */
export function podSources(): DashboardSource[] {
  return [createPodSource()];
}
export function podKinds(): PanelKind[] {
  return podPanelKinds();
}
export function containerSources(): DashboardSource[] {
  return [createContainersSource()];
}
export function containerKinds(): PanelKind[] {
  return kinds();
}
