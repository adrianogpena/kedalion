// g14: Pods source, actions, logs; Containers. Spec: dashboard.md L177-179, L182-186, L189-196. OLD: kedalion/packages/view-grid/src/panels/pods/server.ts,
// panels/containers/{model,server}.ts. Code goes in ../pods-source/ and ../containers/.
import { notImplemented } from "../skeleton";
import type { DashboardSource, PanelKind } from "../types";

/** `pods`: data `{clusters: [{context, namespace, error?: {class, message, login}}], pods: Pod[]}`. */
export function podSources(): DashboardSource[] {
  return notImplemented("g14");
}
export function podKinds(): PanelKind[] {
  return notImplemented("g14");
}
export function containerSources(): DashboardSource[] {
  return notImplemented("g14");
}
export function containerKinds(): PanelKind[] {
  return notImplemented("g14");
}
